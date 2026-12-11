import { ChevronRight } from "lucide-react";
import { type ReactNode, useEffect, useLayoutEffect, useState } from "react";
import { createPortal } from "react-dom";
import { roamgateLocalStorage } from "../../browserStorage";

// Personal build (`chris` branch): on desktop the top bar's contents live in
// a right action rail. Styles are in styles/personal.css.

const EXPANDED_KEY = "personal.railLabels";

/**
 * Phones keep the original top bar. Desktop renders the same children in a
 * full-height rail at the right edge: icons only, or with labels in a panel
 * that overlays the panes, so the terminal never resizes.
 */
export function ActionRail({
  mobile,
  children,
}: {
  mobile: boolean;
  children: ReactNode;
}) {
  const [expanded, setExpanded] = useState(
    roamgateLocalStorage.getItem(EXPANDED_KEY) === "1",
  );

  useEffect(() => {
    roamgateLocalStorage.setItem(EXPANDED_KEY, expanded ? "1" : "");
    // The next click anywhere, the toggle's included, collapses the panel;
    // the toggle's own handler then computes the same value from `expanded`.
    if (expanded)
      window.addEventListener("click", () => setExpanded(false), {
        capture: true,
        once: true,
      });
  }, [expanded]);

  if (mobile) return <header className="topbar">{children}</header>;
  return (
    <nav
      className={`action-rail ${expanded ? "is-expanded" : ""}`}
      onKeyDown={(event) => event.key === "Escape" && setExpanded(false)}
    >
      {children}
      <div className="action-rail-slot" />
      <button
        aria-expanded={expanded}
        title="Toggle labels"
        onClick={() => setExpanded(!expanded)}
      >
        <ChevronRight size={15} />
      </button>
    </nav>
  );
}

/**
 * Renders a div with `className` inside the desktop action rail, for
 * controls owned by components outside it (the tab bar's Inspector and
 * Annotations buttons).
 */
export function ActionRailSlot({
  className,
  children,
}: {
  className: string;
  children: ReactNode;
}) {
  const [slot, setSlot] = useState<Element | null>(null);
  useLayoutEffect(
    () => setSlot(document.querySelector(".action-rail-slot")),
    [],
  );
  return (
    slot && createPortal(<div className={className}>{children}</div>, slot)
  );
}
