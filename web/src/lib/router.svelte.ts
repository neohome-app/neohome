/** Routeur par ancre (#/…) : marche partout, même derrière un proxy, sans configuration. */
function parse() {
  const h = location.hash.replace(/^#/, "") || "/";
  const [path, query = ""] = h.split("?");
  return { path: path || "/", parts: (path || "/").split("/").filter(Boolean), query: new URLSearchParams(query) };
}

export const route = $state(parse());

addEventListener("hashchange", () => {
  Object.assign(route, parse());
  window.scrollTo({ top: 0 });
});

export const go = (path: string) => {
  location.hash = path;
};
