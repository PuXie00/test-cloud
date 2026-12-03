import { createContext, useContext } from "react";

/** A portal keeps the control session's React context, but its DOM belongs to another window. */
export const DisplayDocumentContext = createContext<Document | undefined>(undefined);
export const useDisplayDocument = (): Document => useContext(DisplayDocumentContext) ?? document;
export const useDisplayPortalContainer = () => useContext(DisplayDocumentContext)?.body;
