import { speechSynthesizerContract } from "../application/ports/speech-synthesizer.contract.js";
import { FakeSpeechSynthesizer } from "../../../test/fixtures/fake-speech-synthesizer.js";

speechSynthesizerContract("fake speech synthesizer", () => {
	const synthesizer = new FakeSpeechSynthesizer();
	return { synthesizer, attempts: () => synthesizer.attempts };
});
