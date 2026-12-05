import { TriangleAlert } from "lucide-react";
import type { MockBanner as MockBannerModel } from "../lib/mock";

/**
 * The unmissable mock-inference banner. Full width, high contrast, always on screen for
 * the thing it describes. Use `mockBanner()` / `mockBanners()` from lib/mock to decide
 * whether one is due.
 */
export function MockBanner({ banner }: { banner: MockBannerModel }) {
  return (
    <div
      role="alert"
      data-mock-scope={banner.scope}
      className="flex items-start gap-2 border-y-2 border-crit bg-crit-tint px-4 py-2"
    >
      <TriangleAlert aria-hidden="true" size={16} className="mt-0.5 shrink-0 text-crit" />
      <p className="text-[13px] text-fg">
        <strong className="font-bold tracking-wide">{banner.text}</strong>{" "}
        <span className="text-fg/90">{banner.detail}</span>
      </p>
    </div>
  );
}
