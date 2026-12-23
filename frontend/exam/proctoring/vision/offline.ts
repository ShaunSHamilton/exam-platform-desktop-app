type Scope = {
  location: Pick<Location, "href" | "protocol" | "host">;
  fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  import?: (url: string) => Promise<unknown>;
  ModuleFactory?: unknown;
};

export function isLocal(address: string, page: Scope["location"]) {
  const url = new URL(address, page.href);
  if (url.protocol === "blob:" || url.protocol === "data:") return true;
  return url.protocol === page.protocol && url.host === page.host;
}

/**
 * The vision library sends usage statistics to its maker. A page policy does not reach into
 * workers, so everything that is not part of this app is refused here.
 */
export function goOffline(
  scope: Scope,
  load: (url: string) => Promise<{ default: unknown }> = (url) => import(/* @vite-ignore */ url),
) {
  const { fetch, location } = scope;
  const refused = () => Promise.reject(new TypeError("Blocked a request that leaves this device."));
  scope.fetch = (input, init) =>
    isLocal(input instanceof Request ? input.url : String(input), location)
      ? fetch.call(scope, input, { ...init, redirect: "error" })
      : refused();
  for (const name of ["XMLHttpRequest", "WebSocket", "EventSource", "WebTransport"]) {
    Reflect.deleteProperty(scope, name);
  }
  // The library expects its loader to register itself, which only works in classic workers.
  scope.import = async (url) => {
    if (!isLocal(url, location)) return refused();
    const loader = await load(url);
    scope.ModuleFactory ??= loader.default;
    return loader;
  };
}
