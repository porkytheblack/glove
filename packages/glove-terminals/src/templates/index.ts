// Terminals many agents need, ready to give to `mountTerminals`:
//
//   mountTerminals(glove, { …, templates: [productComparison, placesMap] })
//
// Each one becomes a tool of the agent, so give it only those it has a use for.

export { placesMap } from "./places-map";
export { priceComparison } from "./price-comparison";
export { productComparison } from "./product-comparison";
export { routeMap } from "./route-map";
