import { expect, test } from "vitest";
import { wordSearch } from "./search.ts";

test("rare shared words rank first; concepts without a shared word are left out", () => {
  const search = wordSearch([
    { code: "A", display: "Krankheit der Niere" },
    { code: "B", display: "Krankheit der Lunge" },
    { code: "C", display: "Fraktur" },
  ]);
  expect(search("Bekannte Krankheit, betroffen ist die Lunge.").map((c) => c.code)).toEqual(["B", "A"]);
  expect(search("xy")).toEqual([]);
  expect(wordSearch([])("Lunge")).toEqual([]);
});
