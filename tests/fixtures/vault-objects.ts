/**
 * @file In-memory object endpoint for invoice tests in Node and the annual
 * browser run. Only the transport is simulated. The vault encrypts and verifies
 * every file, and the caller checks the separate envelope commit.
 */

export function vaultObjects() {
  const sizes = new Map<string, number>();
  const files = new Map<string, Uint8Array<ArrayBuffer>>();

  function request(url: string, init?: RequestInit) {
    const path = new URL(url, "https://workspace.invalid");
    if (path.pathname !== "/api/vault/objects") throw new Error("Unexpected request");
    if (init?.method === "POST") {
      const id = crypto.randomUUID();
      sizes.set(id, Number(new Headers(init.headers).get("x-object-size")));
      return Response.json({ id });
    }
    const id = path.searchParams.get("id")!;
    if (init?.method === "PUT") {
      const bytes = init.body;
      if (!(bytes instanceof Uint8Array) || bytes.length !== sizes.get(id) || files.has(id))
        throw new Error("Unexpected object upload");
      files.set(id, new Uint8Array(bytes));
      return Response.json({ ok: true });
    }
    const file = files.get(id);
    return file ? new Response(file) : new Response(null, { status: 404 });
  }

  return { files, request };
}
