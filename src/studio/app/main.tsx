import "./zod-config.js";
import { createRoot } from "react-dom/client";
import { Studio } from "./app.js";
import { StudioErrorBoundary } from "./error-boundary.js";
import { studioClient, takeLaunchToken } from "./client.js";
import "./studio.css";

const element = document.getElementById("studio");
if (!element) throw new Error("Missing Studio root");
const token = takeLaunchToken();
createRoot(element).render(
  token ? (
    <StudioErrorBoundary>
      <Studio client={studioClient(token)} />
    </StudioErrorBoundary>
  ) : (
    <main className="project-page">
      <h1>Open Studio from your project</h1>
      <p>
        Run <code>pnpm dev</code> to start a new Studio session.
      </p>
    </main>
  ),
);
