import { LayoutList } from "lucide-react";
import { sessionPanel, useSessionPanelOpen } from "../../sessionCards";
import { useSessionRows } from "./sessionRows";

// Personal build (`chris` branch). Styles are in styles/personal.css, as
// the panel's own load with it.

/** The rail's button: opens the panel, and counts the sessions that wait. */
export function SessionPanelButton() {
  const open = useSessionPanelOpen();
  const waiting = useSessionRows().filter(
    (row) => row.state === "needs-you",
  ).length;
  const label = waiting
    ? `Sessions (${waiting} need${waiting === 1 ? "s" : ""} you)`
    : "Sessions";
  return (
    <button
      type="button"
      className={`topbar-button session-panel-button ${open ? "is-active" : ""}`}
      aria-label={label}
      aria-pressed={open}
      title={label}
      onClick={sessionPanel.toggle}
    >
      <LayoutList size={15} aria-hidden="true" />
      <span>Sessions</span>
      {waiting ? (
        <b className="session-panel-count" aria-hidden="true">
          {waiting}
        </b>
      ) : null}
    </button>
  );
}
