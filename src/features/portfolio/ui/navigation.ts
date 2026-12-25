// Tiny tab-navigation seam. The active top-level tab lives in the app shell;
// this context lets any nested component (e.g. a hint linking to Settings)
// switch tabs without prop-drilling. No router dependency.

import { createContext, useContext } from "react";

export type TabId = "dashboard" | "expenses" | "investments" | "accounts" | "settings";

/** `open`: also open the tab's import. */
type Navigate = (tab: TabId, open?: "import") => void;

export const NavContext = createContext<Navigate>(() => undefined);

/** Switch the active top-level tab. */
export function useNavigate(): Navigate {
  return useContext(NavContext);
}
