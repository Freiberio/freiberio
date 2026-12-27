/**
 * @file Exercise the browser's encrypted transport and write queue with controlled
 * responses, including stale revisions, session loss and timer continuity.
 */

import test from "node:test";
import assert from "node:assert/strict";
import {
  generateRecoveryKey,
  importRecoveryKey,
  encryptWorkspace,
  decryptWorkspace,
} from "../../src/lib/vault/crypto";
import {
  encryptedBackup,
  openVault,
  lockVault,
  isUnlocked,
  workspaceRequest,
} from "../../src/lib/vault/client";
import {
  readLocal,
  saveBankCommand,
  writeLocal,
} from "../../src/lib/vault/local";
import { newExpense } from "../../src/lib/ledger";
import { receivables } from "../fixtures/receivables";
import { exampleBackup } from "../fixtures/workspace-backup";

test("a form queued behind a refresh cannot overwrite the refreshed record", async (t) => {
  const key = await importRecoveryKey(generateRecoveryKey());
  const data = exampleBackup();
  const owner = "form-conflict";
  const initial = await encryptWorkspace(key, data, {
    workspaceId: owner,
    keyId: crypto.randomUUID(),
    revision: 1,
  });
  const newer = structuredClone(data);
  newer.clients[0].name = "New name";
  const envelope = await encryptWorkspace(key, newer, {
    ...initial,
    revision: 2,
  });
  openVault(owner, key, initial, data);
  t.after(() => lockVault(false));
  const requests: string[] = [];
  t.mock.method(
    globalThis,
    "fetch",
    async (_path: string, init: RequestInit) => {
      requests.push(init.method ?? "GET");
      return Response.json({ envelope });
    },
  );

  const original = data.clients[0];
  const refresh = readLocal("workspace");
  const edit = writeLocal("workspace", {
    action: "save-client",
    id: original.id,
    original,
    name: original.name,
    notes: "Keep these notes",
  });
  assert.equal((await refresh).status, 200);
  assert.equal((await edit).status, 409);
  assert.deepEqual(requests, ["GET"]);
});

for (const status of [200, 401]) {
  test(`a delayed ${status} and queued operations stay in the old unlock session`, async (t) => {
    const owner = "reopened";
    const key = await importRecoveryKey(generateRecoveryKey());
    const data = exampleBackup();
    const envelope = await encryptWorkspace(key, data, {
      workspaceId: owner,
      keyId: crypto.randomUUID(),
      revision: 1,
    });
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const requests: string[] = [];
    t.mock.method(
      globalThis,
      "fetch",
      async (path: string, init: RequestInit) => {
        requests.push((init.method ?? "GET") + " " + path);
        if (requests.length === 1) {
          started.resolve();
          await release.promise;
          if (status === 401)
            return Response.json({ error: "Please sign in." }, { status });
        }
        return Response.json({ envelope });
      },
    );
    openVault(owner, key, envelope, data);
    t.after(() => lockVault(false));
    const read = readLocal("workspace");
    await started.promise;
    const create = (name: string) =>
      writeLocal("workspace", { action: "save-client", name });
    const edit = create("Queued before lock");
    const exportResult = assert.rejects(encryptedBackup(), { status: 423 });
    const file = new File(
      ["%PDF-1.6\nFictional attachment\n"],
      "fictional.pdf",
    );
    const attachment = saveBankCommand(
      {
        action: "expense",
        revision: 0,
        expense: newExpense("REGULAR", "2026-03-20", 10000),
        assets: [],
        payments: [],
        confirm: "review",
        documents: [],
      },
      [file],
    );
    lockVault(false);
    const locked = create("Submitted while locked");
    openVault(owner, key, envelope, await decryptWorkspace(key, envelope));
    release.resolve();

    const [old, queued, duringLock, receipt] = await Promise.all([
      read,
      edit,
      locked,
      attachment,
      exportResult,
    ]);
    assert.equal(old.status, 423);
    assert.equal(queued.status, 423);
    assert.equal(duringLock.status, 423);
    assert.ok(!receipt.ok && receipt.status === 423);
    assert.deepEqual(requests, ["GET /api/vault"]);
    assert.ok(isUnlocked(owner));
    assert.equal((await create("Fresh edit")).status, 200);
    assert.deepEqual(requests, ["GET /api/vault", "PUT /api/vault"]);
  });
}

test("a PUT already sent may commit after locking, but cannot publish in a reopened session", async (t) => {
  const owner = "pending-save";
  const key = await importRecoveryKey(generateRecoveryKey());
  const data = exampleBackup();
  let stored = await encryptWorkspace(key, data, {
    workspaceId: owner,
    keyId: crypto.randomUUID(),
    revision: 1,
  });
  const sent = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const revisions: number[] = [];
  t.mock.method(
    globalThis,
    "fetch",
    async (_path: string, init: RequestInit) => {
      if (init.method !== "PUT") return Response.json({ envelope: stored });
      const body = JSON.parse(String(init.body));
      revisions.push(body.expectedRevision);
      sent.resolve();
      await release.promise;
      if (body.expectedRevision !== stored.revision)
        return Response.json({ error: "Conflict" }, { status: 409 });
      stored = body.envelope;
      return Response.json({ ok: true });
    },
  );
  t.after(() => lockVault(false));
  openVault(owner, key, stored, data);
  const create = (name: string) =>
    writeLocal("workspace", { action: "save-client", name });
  const pending = create("Already sent");
  await sent.promise;
  lockVault(false);
  openVault(owner, key, stored, await decryptWorkspace(key, stored));
  release.resolve();
  assert.equal((await pending).status, 423);
  assert.equal(stored.revision, 2);

  // The new tab session still holds revision one until it reads the server.
  assert.equal((await create("After reopening")).status, 409);
  assert.deepEqual(revisions, [1, 1]);
  const refreshed = await (await readLocal("workspace")).json();
  assert.equal(refreshed.clients[0].name, "Already sent");
  assert.equal((await create("After reopening")).status, 200);
  assert.deepEqual(revisions, [1, 1, 2]);
});

test("browser transport only sends ciphertext, serializes writes, rejects stale saves and clears access on lock", async () => {
  const realFetch = globalThis.fetch;
  const secret = generateRecoveryKey(),
    key = await importRecoveryKey(secret),
    owner = "transport-test";
  let backup = exampleBackup();
  const client = backup.clients[0];
  let stored = await encryptWorkspace(key, backup, {
    workspaceId: owner,
    keyId: crypto.randomUUID(),
    revision: 1,
  });
  const bodies: string[] = [];
  globalThis.fetch = async (input, init) => {
    assert.equal(input, "/api/vault");
    if (init?.method === "PUT") {
      bodies.push(String(init.body));
      const body = JSON.parse(String(init.body));
      assert.deepEqual(Object.keys(body).sort(), [
        "envelope",
        "expectedRevision",
      ]);
      if (body.expectedRevision !== stored.revision)
        return Response.json(
          {
            error:
              "Your workspace changed on another device. Reload before trying again.",
          },
          { status: 409 },
        );
      stored = body.envelope;
      return Response.json({ ok: true });
    }
    return Response.json({ workspaceId: owner, envelope: stored });
  };
  try {
    openVault(owner, key, stored, backup);
    const request = (name: string, original = client) =>
      workspaceRequest("/api/workspace", {
        method: "POST",
        body: JSON.stringify({
          action: "save-client",
          id: original.id,
          original,
          name,
          email: original.email,
          notes: original.notes,
        }),
      });
    const results = await Promise.all([
      request("Secret client A"),
      request("Secret client B"),
      writeLocal("workspace", {
        action: "save-client",
        name: "Secret client C",
      }),
    ]);
    assert.deepEqual(
      results.map((r) => r.status),
      [200, 409, 200],
    );
    assert.equal(stored.revision, 3);
    const saved = await decryptWorkspace(key, stored);
    assert.deepEqual(
      saved.clients.map((row) => row.name),
      ["Secret client A", "Secret client C"],
    );
    assert.equal(
      bodies.some(
        (body) => body.includes("Secret client") || body.includes(secret),
      ),
      false,
    );
    stored = await encryptWorkspace(key, saved, {
      ...stored,
      revision: 4,
    });
    assert.equal((await request("Stale edit", saved.clients[0])).status, 409);
    assert.equal(bodies.length, 3);
    const refreshed = await (await workspaceRequest("/api/workspace")).json();
    assert.equal(refreshed.clients[0].name, "Secret client A");
    assert.equal(
      (await request("Refreshed edit", refreshed.clients[0])).status,
      200,
    );
    lockVault(false);
    assert.equal(isUnlocked(owner), false);
    assert.equal((await request("Locked edit")).status, 423);
  } finally {
    lockVault(false);
    globalThis.fetch = realFetch;
  }
});

test("typed local bank saves preserve command errors and send only encrypted writes", async (t) => {
  const key = await importRecoveryKey(generateRecoveryKey());
  const data = exampleBackup();
  const envelope = await encryptWorkspace(key, data, {
    workspaceId: "bank-command",
    keyId: crypto.randomUUID(),
    revision: 1,
  });
  openVault("bank-command", key, envelope, data);
  t.after(() => lockVault(false));
  const description = "Private bank statement";
  const bodies: string[] = [];
  t.mock.method(
    globalThis,
    "fetch",
    async (path: string, init: RequestInit) => {
      assert.equal(path, "/api/vault");
      assert.equal(init.method, "PUT");
      bodies.push(String(init.body));
      return Response.json({ ok: true });
    },
  );
  const result = await saveBankCommand({
    action: "import",
    expectedIndices: [0],
    rows: [
      {
        date: "2026-03-20",
        description,
        externalId: "one",
        currencyCode: "EUR",
        account: "Studio",
        amountMinor: 11900,
      },
    ],
  });
  assert.equal(result.ok, true);
  assert.equal(result.result.imported, 1);
  assert.equal(bodies.length, 1);
  assert.equal(bodies[0].includes(description), false);
  const saved = await decryptWorkspace(key, JSON.parse(bodies[0]).envelope);
  assert.equal(saved.transactions![0].description, description);

  // The import succeeded, but this row has never been classified. A clear
  // must fail locally without publishing an empty edit to the vault.
  const clear = await saveBankCommand({
    action: "classify",
    bankId: saved.transactions![0].id,
    revision: saved.ledger!.revision,
    entry: null,
  });
  assert.deepEqual(clear, {
    ok: false,
    status: 409,
    error: "This transaction changed. Reopen it and try again.",
  });
  assert.equal(bodies.length, 1);

  const undo = {
    action: "undo",
    revision: 0,
    token: crypto.randomUUID(),
  } as const;
  const stale = await saveBankCommand(undo);
  assert.equal(stale.ok, false);
  assert.equal(stale.status, 409);
  assert.match(stale.error, /Undo/);
  lockVault(false);
  const locked = await saveBankCommand(undo);
  assert.equal(locked.ok, false);
  assert.equal(locked.status, 423);
  assert.equal(bodies.length, 1);
});

test("local reads refresh, copy queued inputs and respect a cancelled read", async (t) => {
  const key = await importRecoveryKey(generateRecoveryKey());
  const data = exampleBackup();
  let envelope = await encryptWorkspace(key, data, {
    workspaceId: "local",
    keyId: crypto.randomUUID(),
    revision: 1,
  });
  openVault("local", key, envelope, data);
  t.after(() => lockVault(false));
  const requests: string[] = [];
  t.mock.method(
    globalThis,
    "fetch",
    async (path: string, init: RequestInit) => {
      assert.equal(path, "/api/vault");
      requests.push(init.method ?? "GET");
      if (init.method === "PUT")
        envelope = JSON.parse(String(init.body)).envelope;
      return Response.json({ envelope });
    },
  );
  const draft = {
    action: "save-client" as const,
    id: data.clients[0].id,
    original: data.clients[0],
    name: "Sent",
  };
  const pending = writeLocal("workspace", draft);
  draft.name = "Next";
  assert.equal((await pending).ok, true);
  const clients = await (await readLocal("workspace")).json();
  assert.equal(clients.clients[0].name, "Sent");
  const invoice = await readLocal(
    "invoices",
    new URLSearchParams({ id: data.invoices[0].id }),
  );
  assert.equal((await invoice.json()).invoice.id, data.invoices[0].id);
  const csv = await readLocal("workspace", "export=csv");
  assert.match(csv.headers.get("content-type")!, /text\/csv/);
  const cancelled = new AbortController();
  cancelled.abort();
  await assert.rejects(readLocal("business-profile", "", cancelled.signal), {
    name: "AbortError",
  });
  assert.deepEqual(requests, ["PUT", "GET", "GET", "GET"]);
});

test("queued expenses keep the submitted files and reuse identical originals", async (t) => {
  const key = await importRecoveryKey(generateRecoveryKey());
  const data = exampleBackup();
  const envelope = await encryptWorkspace(key, data, {
    workspaceId: "originals",
    keyId: crypto.randomUUID(),
    revision: 1,
  });
  openVault("originals", key, envelope, data);
  t.after(() => lockVault(false));
  const objectId = crypto.randomUUID();
  const objectPath = "/api/vault/objects";
  let ciphertext: ArrayBuffer;
  let stored = envelope;
  let reservations = 0;
  const commits: (string[] | undefined)[] = [];
  t.mock.method(
    globalThis,
    "fetch",
    async (path: string, init: RequestInit) => {
      if (path === objectPath) {
        assert.equal(init.method, "POST");
        reservations++;
        return Response.json({ id: objectId });
      }
      if (path === objectPath + "?id=" + objectId) {
        if (init.method === "PUT") {
          ciphertext = await new Response(init.body).arrayBuffer();
          return Response.json({ ok: true });
        }
        return new Response(ciphertext);
      }
      assert.equal(path, "/api/vault");
      assert.equal(init.method, "PUT");
      const body = JSON.parse(String(init.body));
      stored = body.envelope;
      commits.push(body.commit);
      return Response.json({ ok: true });
    },
  );

  async function submit(files: File[], nextSelection: File[]) {
    const hasAttachment = files.length > 0;
    const expense = newExpense("REGULAR", "2026-03-20", 10000);
    expense.supplier = "Studio";
    const pending = saveBankCommand(
      {
        action: "expense",
        revision: commits.length,
        expense,
        assets: [],
        payments: [],
        confirm: "review",
        documents: [],
      },
      files,
    );
    // Reuse the form before the queued callback gets its first turn.
    expense.supplier = "Next supplier";
    files.splice(0, files.length, ...nextSelection);
    const saved = await pending;
    assert.equal(saved.ok, true, saved.ok ? undefined : saved.error);
    assert.deepEqual(expense.documents, []);

    const { ledger } = await decryptWorkspace(key, stored);
    assert.equal(ledger!.documents.length, 1);
    const original = ledger!.documents[0];
    assert.equal(original.filename, "fictional.pdf");
    const bill = ledger!.expenses.at(-1)!;
    assert.equal(bill.supplier, "Studio");
    assert.deepEqual(bill.documents, hasAttachment ? [original.id] : []);
  }

  const file = new File(["%PDF-1.6\nFictional attachment\n"], "fictional.pdf");
  const other = new File(["%PDF-1.6\nNext bill\n"], "next.pdf");
  await submit([file, file], []);
  await submit([file], [other]);
  await submit([], [other]);
  assert.equal(reservations, 1);
  assert.deepEqual(commits, [[objectId], undefined, undefined]);
});

test("a queued external sale checks the submitted PDF count even after the list is cleared", async (t) => {
  const key = await importRecoveryKey(generateRecoveryKey());
  const data = receivables([10000], [11900]);
  const envelope = await encryptWorkspace(key, data, {
    workspaceId: "external",
    keyId: crypto.randomUUID(),
    revision: 1,
  });
  openVault("external", key, envelope, data);
  t.after(() => lockVault(false));
  const requests: string[] = [];
  t.mock.method(globalThis, "fetch", async (path: string, init: RequestInit) => {
    requests.push((init.method ?? "GET") + " " + path);
    return Response.json({ envelope });
  });

  const date = "2026-12-10";
  const files = ["one.pdf", "two.pdf"].map(
    (name) => new File(["%PDF-1.6\n"], name),
  );
  const refresh = readLocal("workspace");
  const pending = saveBankCommand(
    {
      action: "receipt",
      revision: data.ledger!.revision,
      bankId: data.transactions![0].id,
      date,
      conversionDate: date,
      source: "Example",
      rate: "1",
      fee: 0,
      feeCurrency: "EUR",
      valuations: [],
      external: {
        number: "EXT-101",
        client: "Example",
        date,
        serviceDate: date,
        currency: "EUR",
        total: 11900,
        kind: "standard",
        status: "REGULAR",
        vatMinor: 1900,
      },
    },
    files,
  );
  files.length = 0;
  assert.equal((await refresh).status, 200);
  assert.deepEqual(await pending, {
    ok: false,
    status: 400,
    error: "Choose one PDF up to 10 MB.",
  });
  assert.deepEqual(requests, ["GET /api/vault"]);
});

test("a saved timer survives session expiry and includes time spent locked", async (t) => {
  const realFetch = globalThis.fetch;
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-14T10:00:00Z") });
  const key = await importRecoveryKey(generateRecoveryKey());
  const owner = "timer-session-test";
  const backup = exampleBackup();
  backup.clients[0].archived = false;
  backup.projects[0].archived = false;
  let stored = await encryptWorkspace(key, backup, {
    workspaceId: owner, keyId: crypto.randomUUID(), revision: 1,
  });
  let expired = false;
  globalThis.fetch = async (_input, init) => {
    if (expired) return Response.json({ error: "Please sign in." }, { status: 401 });
    if (init?.method === "PUT") {
      const body = JSON.parse(String(init.body));
      assert.equal(body.expectedRevision, stored.revision);
      stored = body.envelope;
      return Response.json({ ok: true });
    }
    return Response.json({ workspaceId: owner, envelope: stored });
  };
  const write = (body: object) => workspaceRequest("/api/workspace", {
    method: "POST", body: JSON.stringify(body),
  });
  try {
    openVault(owner, key, stored, backup);
    assert.equal((await write({
      action: "start", projectId: backup.projects[0].id,
      description: "Across expiry", status: "UNBILLED",
    })).status, 200);
    const running = (await decryptWorkspace(key, stored)).entries.find((e) => !e.endedAt)!;
    assert.ok(running);
    expired = true;
    assert.equal((await write({ action: "stop", id: running.id })).status, 401);
    assert.equal(isUnlocked(owner), false);
    assert.equal((await decryptWorkspace(key, stored)).entries.find((e) => e.id === running.id)!.endedAt, null);
    t.mock.timers.tick(25 * 60 * 60_000);
    expired = false;
    openVault(owner, key, stored, await decryptWorkspace(key, stored));
    assert.equal((await write({ action: "stop", id: running.id })).status, 200);
    const stopped = (await decryptWorkspace(key, stored)).entries.find((e) => e.id === running.id)!;
    assert.equal(stopped.startedAt, running.startedAt);
    assert.equal(stopped.durationSeconds, 25 * 60 * 60);
  } finally {
    lockVault(false);
    globalThis.fetch = realFetch;
    t.mock.timers.reset();
  }
});
