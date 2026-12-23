// Import this first. The vision library sends usage statistics to its maker. A page policy does not
// reach into workers, so everything that is not part of this app is refused here.
type Loader = { import?: (url: string) => Promise<unknown>; ModuleFactory?: unknown };
const scope = self as typeof self & Loader;

export function isLocal(address: string, page: Pick<Location, "href" | "protocol" | "host">) {
  const url = new URL(address, page.href);
  if (url.protocol === "blob:" || url.protocol === "data:") return true;
  return url.protocol === page.protocol && url.host === page.host;
}

const { fetch } = scope;
scope.fetch = (input, init) =>
  isLocal(input instanceof Request ? input.url : String(input), scope.location)
    ? fetch.call(scope, input, init)
    : Promise.reject(new TypeError("Blocked a request that leaves this device."));
Reflect.deleteProperty(scope, "XMLHttpRequest");
Reflect.deleteProperty(scope, "WebSocket");

// The library expects its loader to register itself, which only works in classic workers.
scope.import ??= async (url) => {
  const loader = await import(/* @vite-ignore */ url);
  scope.ModuleFactory ??= loader.default;
  return loader;
};
