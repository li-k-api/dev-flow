/**
 * A tiny method + path router. A route matches an exact path, or a predicate for
 * path families (e.g. `/api/files/raw/...`). The first registered match wins.
 */
export function createRouter() {
  const routes = [];
  return {
    add(method, path, handler) {
      const match = typeof path === 'function' ? path : (pathname) => pathname === path;
      routes.push({ method, match, handler });
    },
    find(method, pathname) {
      return routes.find((r) => r.method === method && r.match(pathname))?.handler ?? null;
    },
  };
}
