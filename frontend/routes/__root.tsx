import { createRootRoute, Outlet } from "@tanstack/react-router";
import { AttemptProvider } from "../attempt";
import { UpdateGate } from "../update";

export const Route = createRootRoute({
  component: RootLayout,
});

function RootLayout() {
  return (
    <main>
      <UpdateGate>
        <AttemptProvider>
          <Outlet />
        </AttemptProvider>
      </UpdateGate>
    </main>
  );
}
