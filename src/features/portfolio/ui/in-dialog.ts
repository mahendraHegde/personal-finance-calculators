import { createContext } from "react";

/** What something inside a dialog can do with it: close it, or press its Save, as Enter in a field does.
 *  There is no Save while it is off. */
export const InDialog = createContext<{ close: () => void; save: () => HTMLButtonElement | null | undefined }>({ close: () => {}, save: () => null });
