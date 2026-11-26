import type { Story } from "@swiftcue/engine";

export function sampleStory(): Story {
  return {
    id: "sample-billing",
    title: "Billing release",
    claim: "I held the release until we fixed the retry bug.",
    situation: "Failed payments were at 2.0% and a retry change risked a second incident.",
    action: "I showed the product manager the failure log and we shipped the fix behind a flag first.",
    result: "Failed payments fell to 1.3% and the release went out with no outage.",
    metric: "2.0% to 1.3%",
    competencies: ["disagreement", "product manager", "billing"],
    willNotClaim: ["missed deadline"],
    codeNote: "",
    kinds: ["behavioral"],
    confirmed: true,
    updatedAt: Date.now(),
  };
}

export function blankStory(): Story {
  return {
    id: crypto.randomUUID(),
    title: "",
    claim: "",
    situation: "",
    action: "",
    result: "",
    metric: "",
    competencies: [],
    willNotClaim: [],
    codeNote: "",
    kinds: ["behavioral"],
    confirmed: false,
    updatedAt: Date.now(),
  };
}
