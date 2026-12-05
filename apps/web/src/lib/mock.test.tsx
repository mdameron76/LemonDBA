import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { MockBanner } from "../components/MockBanner";
import { MOCK_BANNER_TEXT, mockBanner, mockBanners } from "./mock";

describe("mock-inference banner logic", () => {
  it("uses the required wording", () => {
    expect(MOCK_BANNER_TEXT).toBe(
      "MOCK INFERENCE — results were produced by the test mock, not by a model.",
    );
  });

  it("shows nothing when neither the runtime nor the investigation is mock", () => {
    expect(mockBanners({ runtimeIsMock: false, investigationIsMock: false })).toEqual([]);
    expect(mockBanner("runtime", false)).toBeNull();
    expect(mockBanner("investigation", false)).toBeNull();
  });

  it("shows nothing while the flags are unknown: it never guesses", () => {
    expect(mockBanners({})).toEqual([]);
    expect(mockBanner("runtime", undefined)).toBeNull();
    expect(mockBanner("investigation", null)).toBeNull();
  });

  it("shows the runtime banner when the runtime is the mock", () => {
    const banners = mockBanners({ runtimeIsMock: true });
    expect(banners.map((b) => b.scope)).toEqual(["runtime"]);
    expect(banners[0]?.text).toBe(MOCK_BANNER_TEXT);
  });

  it("shows the investigation banner for a mock investigation even after the runtime is real again", () => {
    const banners = mockBanners({ runtimeIsMock: false, investigationIsMock: true });
    expect(banners.map((b) => b.scope)).toEqual(["investigation"]);
    expect(banners[0]?.detail).toMatch(/this investigation/i);
  });

  it("shows both when both are mock, investigation first", () => {
    expect(mockBanners({ runtimeIsMock: true, investigationIsMock: true }).map((b) => b.scope)).toEqual([
      "investigation",
      "runtime",
    ]);
  });

  it("renders as an alert containing the required text", () => {
    const banner = mockBanner("investigation", true);
    expect(banner).not.toBeNull();
    render(<MockBanner banner={banner!} />);
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent(MOCK_BANNER_TEXT);
    expect(alert).toHaveAttribute("data-mock-scope", "investigation");
  });
});
