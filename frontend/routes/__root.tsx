import { createRootRoute, Outlet } from "@tanstack/react-router";
import { AttemptProvider } from "../attempt";

export const Route = createRootRoute({
  component: RootLayout,
});

function RootLayout() {
  return (
    <main>
      <AttemptProvider>
        <Outlet />
      </AttemptProvider>
    </main>
  );
}
