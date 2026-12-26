import type { TerminalTemplate } from "../template";
import { BUTTON, CONFIRM, FACTS, PICTURE, PROMPT, TITLE, choose, entries, factNames, factOf, fields, flag, known, listOf, number, text, words } from "./parts";

/** Places on a map and in a list. Choosing one in either shows it. */
export const placesMap: TerminalTemplate = {
  template: "places_map",
  about: "Show up to 50 places on a map and in a list beside it, such as places to stay or to eat, so that the person can look around and choose one",
  data: fields({
    title: TITLE,
    prompt: PROMPT,
    places: listOf(fields({
      name: text("What it is called"),
      id: text("What you want back when it is chosen. A number when left out"),
      lat: number("Its latitude"),
      lng: number("Its longitude"),
      price: text("With its currency, such as €120. It is shown on the pin"),
      detail: text("One line about it"),
      image: PICTURE,
      facts: FACTS,
      url: text("The https address of its page"),
    }, ["name", "lat", "lng"]), 50, "The places, the best first"),
    search: flag("Let the person ask for places where they moved the map to. You are told the area as the event search_area, and change the places with glove_terminal_update"),
    button: BUTTON,
    confirm: CONFIRM,
  }, ["title", "places"]),
  document(data) {
    const given = entries(data.places).filter((place) => words(place.name) && typeof place.lat === "number" && typeof place.lng === "number");
    const names = factNames(given);
    const places = given.map((place, index) => known({
      id: words(place.id) ?? String(index + 1), name: place.name, lat: place.lat, lng: place.lng,
      price: place.price, detail: place.detail, image: place.image, url: place.url,
      facts: known(Object.fromEntries(names.map((name, at) => [`fact${at + 1}`, factOf(place, name)]))),
    }));
    return known({
      title: data.title,
      prompt: data.prompt,
      state: { places, selected: null, ...(data.search === true ? { area: null } : {}) },
      background: {
        type: "map",
        props: { pin_label: "{{$item.price}}", pin_detail: "{{$item.name}}" },
        bind: { pins: "places", selected: "selected", ...(data.search === true ? { viewport: "area" } : {}) },
        on: {
          select: [{ op: "push", layer: "place" }],
          ...(data.search === true ? { search_area: [{ op: "emit", event: "search_area", payload: "{{area}}" }] } : {}),
        },
      },
      layers: [
        {
          id: "places", kind: "rail", title: data.title, selected: "selected",
          list: {
            from: "places", title: "{{$item.name}}", detail: "{{$item.detail}}", value: "{{$item.price}}", image: "{{$item.image}}",
            on_tap: [{ op: "push", layer: "place" }],
          },
        },
        {
          id: "place", kind: "detail", title: "{{places.@selected.name}}", when: { exists: "places.@selected" },
          headline: { value: "{{places.@selected.price}}", kind: "price" },
          summary: "{{places.@selected.detail}}",
          images: [{ url: "{{places.@selected.image}}", alt: "{{places.@selected.name}}" }],
          facts: names.map((name, at) => ({ name, value: `{{places.@selected.facts.fact${at + 1}}}` })),
          source: { url: "{{places.@selected.url}}" },
          buttons: [choose(data, { style: "primary", value: "{{selected}}" })],
        },
      ],
    });
  },
};
