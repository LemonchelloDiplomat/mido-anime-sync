import { describe, expect, it } from "vitest";
import { parseYummyDetails } from "../src/services/yummyanime.js";

describe("YummyAnime metadata credits", () => {
  it("normalizes staff, producers and licensors when the detail payload supplies them", () => {
    const details = parseYummyDetails({
      response: {
        anime_id: 10004,
        title: "Credits fixture",
        staff: [
          { id: 41, name: "Aoi Director", role: "director", language: "ja" },
          { staff_id: 42, title: "Mika Writer", role: "screenplay" },
        ],
        people: [{ id: 43, name: "Fallback Person", role: "music" }],
        producers: [{ id: 51, name: "Example Producer" }],
        licensors: [{ id: 61, name: "Example Licensor" }],
      },
    });

    expect(details.identity?.staff).toEqual([
      { name: "Aoi Director", externalId: "41", role: "director", language: "ja" },
      { name: "Mika Writer", externalId: "42", role: "screenplay" },
    ]);
    expect(details.identity?.producers).toEqual([
      { name: "Example Producer", externalId: "51", role: "producer" },
    ]);
    expect(details.identity?.licensors).toEqual([
      { name: "Example Licensor", externalId: "61", role: "licensor" },
    ]);
  });

  it("does not invent credits when the provider omits them", () => {
    const details = parseYummyDetails({
      response: { anime_id: 10005, title: "No credits fixture" },
    });

    expect(details.identity?.staff).toBeUndefined();
    expect(details.identity?.producers).toBeUndefined();
    expect(details.identity?.licensors).toBeUndefined();
  });
});
