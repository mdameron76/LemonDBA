/**
 * Mock-inference disclosure.
 *
 * The API can run with a deterministic test mock instead of a model. Anything produced
 * that way must be labelled so it can never be mistaken for model output.
 */

export const MOCK_BANNER_TEXT =
  "MOCK INFERENCE — results were produced by the test mock, not by a model.";

export type MockScope = "runtime" | "investigation";

export interface MockSignals {
  /** `is_mock` from `GET /runtime`. Undefined while the runtime status is unknown. */
  runtimeIsMock?: boolean | undefined;
  /** `inference_is_mock` from the investigation on screen, if there is one. */
  investigationIsMock?: boolean | undefined;
}

export interface MockBanner {
  scope: MockScope;
  text: string;
  /** What exactly is mock, so the banner cannot be read as applying to something else. */
  detail: string;
}

const DETAIL: Record<MockScope, string> = {
  runtime:
    "The AI runtime is the in-process test mock. New investigations will not use a model.",
  investigation:
    "This investigation ran against the test mock. Its AI assessment is test output, not analysis.",
};

/**
 * Which banners must be shown. The investigation banner is tied to the stored record, so it
 * stays even after the runtime is switched back to a real model.
 */
export function mockBanners(signals: MockSignals): MockBanner[] {
  const banners: MockBanner[] = [];
  if (signals.investigationIsMock === true) {
    banners.push({ scope: "investigation", text: MOCK_BANNER_TEXT, detail: DETAIL.investigation });
  }
  if (signals.runtimeIsMock === true) {
    banners.push({ scope: "runtime", text: MOCK_BANNER_TEXT, detail: DETAIL.runtime });
  }
  return banners;
}

export function mockBanner(scope: MockScope, isMock: boolean | null | undefined): MockBanner | null {
  if (isMock !== true) return null;
  return { scope, text: MOCK_BANNER_TEXT, detail: DETAIL[scope] };
}
