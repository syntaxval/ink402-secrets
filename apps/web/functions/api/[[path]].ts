interface Env {
  SERVER: {
    idFromName(name: string): unknown;
    get(
      id: unknown,
      options: { locationHint: string },
    ): {
      fetch(request: Request): Promise<Response>;
    };
  };
}

/** Everything under /api goes to the one server. It runs in western Europe. */
export const onRequest = ({ request, env }: { request: Request; env: Env }) =>
  env.SERVER.get(env.SERVER.idFromName("main"), { locationHint: "weur" }).fetch(request);
