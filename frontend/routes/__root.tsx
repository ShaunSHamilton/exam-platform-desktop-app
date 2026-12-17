import { createRootRoute, Outlet } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { AttemptProvider, useAttempt } from "../attempt";
import { Practice } from "../practice/practice";
import { UpdateGate } from "../update";

export const Route = createRootRoute({
  component: RootLayout,
});

function SettingsMenu({ practice }: { practice?: () => void }) {
  const drawer = useRef<HTMLDialogElement>(null);

  return (
    <>
      <button
        className="menu-button"
        aria-label="Open settings"
        aria-haspopup="dialog"
        onClick={() => drawer.current?.showModal()}
      >
        <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
          <path d="M2 4h16M2 10h16M2 16h16" stroke="currentColor" strokeWidth="2" />
        </svg>
      </button>
      <dialog className="settings" ref={drawer} aria-labelledby="settings-title" closedby="any">
        <header>
          <h2 id="settings-title">Settings</h2>
          <button aria-label="Close settings" onClick={() => drawer.current?.close()}>
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M2 2l12 12M14 2L2 14" stroke="currentColor" strokeWidth="2" />
            </svg>
          </button>
        </header>
        <fieldset>
          <legend>Theme</legend>
          {["System", "Light", "Dark"].map((label) => (
            <label key={label}>
              <input
                type="radio"
                name="theme"
                value={label.toLowerCase()}
                defaultChecked={document.documentElement.dataset.theme === label.toLowerCase()}
                onChange={({ target }) => {
                  localStorage.setItem("theme", target.value);
                  document.documentElement.dataset.theme = target.value;
                }}
              />
              {label}
            </label>
          ))}
        </fieldset>
        {practice && (
          <button
            className="practice-link"
            onClick={() => {
              drawer.current?.close();
              practice();
            }}
          >
            Practice exam
          </button>
        )}
      </dialog>
    </>
  );
}

function Screen() {
  const { view } = useAttempt();
  const [practice, setPractice] = useState(false);
  const mock = view.page === "home" && view.mock;
  const openPractice = mock && !practice ? () => setPractice(true) : undefined;
  return (
    <>
      <SettingsMenu practice={openPractice} />
      {openPractice ? (
        <button onClick={openPractice}>Open practice exam</button>
      ) : mock ? (
        <Practice onExit={() => setPractice(false)} />
      ) : (
        <Outlet />
      )}
    </>
  );
}

function RootLayout() {
  return (
    <main>
      <UpdateGate>
        <AttemptProvider>
          <Screen />
        </AttemptProvider>
      </UpdateGate>
    </main>
  );
}
