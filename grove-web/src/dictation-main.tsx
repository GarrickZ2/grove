import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import { ThemeProvider } from "./context";
import { DictationWindow } from "./components/AI/DictationWindow";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ThemeProvider>
      <DictationWindow />
    </ThemeProvider>
  </StrictMode>,
);
