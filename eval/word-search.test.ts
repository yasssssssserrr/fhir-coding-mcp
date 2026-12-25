import { expect, test } from "vitest";
import { wordSearch } from "./word-search.ts";

test("rare shared words rank first; codes without a shared word are left out", () => {
  const search = wordSearch([
    { code: "A", title: "Krankheit der Niere" },
    { code: "B", title: "Krankheit der Lunge" },
    { code: "C", title: "Fraktur" },
  ]);
  expect(search("Bekannte Krankheit, betroffen ist die Lunge.")).toEqual(["B", "A"]);
});
