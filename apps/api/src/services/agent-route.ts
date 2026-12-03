/** A workspace member's mount, such as `/eve/comp` (eve's `/eve/<name>/v1/*` routes). */
const NAMED_MOUNT = /^\/eve\/[a-z0-9][a-z0-9_-]*$/;

/**
 * The URL of an eve route on an agent, joined as eve's own client joins it. `agentUrl` is where
 * the agent's routes are mounted: an origin for `eve dev`, which serves `/eve/v1/*`, or a
 * workspace member's mount when deployed, such as `https://agent.example.com/eve/comp`, which
 * serves `/eve/comp/v1/*`. `path` is the route as eve names it (`/eve/v1/session`), with any query.
 */
export function agentRoute(agentUrl: URL, path: string): URL {
  const base = agentUrl.pathname.replace(/\/+$/, "");
  const query = path.indexOf("?");
  const route = query === -1 ? path : path.slice(0, query);
  const search = query === -1 ? "" : path.slice(query);
  const isEveRoute = route === "/eve/v1" || route.startsWith("/eve/v1/");

  const joined =
    isEveRoute && NAMED_MOUNT.test(base) ? `${base}${route.slice(4)}` : `${base}${route}`;

  return new URL(joined + search, agentUrl.origin);
}
