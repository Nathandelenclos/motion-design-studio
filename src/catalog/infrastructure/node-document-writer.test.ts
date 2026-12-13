import { documentWriterContract } from "../application/ports/document-writer.contract.js";
import { NodeDocumentWriter } from "./node-document-writer.js";

documentWriterContract(new NodeDocumentWriter());
