// Loaded into the app under test while it has a lookup key, so the smoke run never calls Geoapify: it finds nothing.
const real = globalThis.fetch;

globalThis.fetch = (input, init) => {
  const { hostname } = new URL(input instanceof Request ? input.url : input);
  return hostname === "api.geoapify.com"
    ? Promise.resolve(Response.json({ results: [], features: [] }))
    : real(input, init);
};
