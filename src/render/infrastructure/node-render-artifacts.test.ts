import { renderArtifactsContract } from "../application/ports/render-artifacts.contract.js";
import { NodeRenderArtifacts } from "./node-render-artifacts.js";

renderArtifactsContract(new NodeRenderArtifacts());
