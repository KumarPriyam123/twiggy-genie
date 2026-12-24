import { useEffect, useRef, useState } from "react";

/** The parts of the Web Speech API we use. TypeScript's DOM types do not include recognition. */
interface Recognition {
  lang: string;
  interimResults: boolean;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onend: (() => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  start(): void;
  stop(): void;
}

function recognitionClass(): (new () => Recognition) | undefined {
  const w = window as unknown as Record<string, new () => Recognition>;
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
}

/** Speech to text with an Indian English model, which also copes with Hinglish. */
export function useDictation(onText: (text: string, isFinal: boolean) => void, onProblem: (message: string) => void) {
  const [supported, setSupported] = useState(false);
  const [listening, setListening] = useState(false);
  const recognition = useRef<Recognition | null>(null);

  useEffect(() => {
    setSupported(recognitionClass() !== undefined);
    return () => recognition.current?.stop();
  }, []);

  function toggle() {
    if (listening) return recognition.current?.stop();
    const Recognizer = recognitionClass();
    if (!Recognizer) return;
    const r = new Recognizer();
    r.lang = "en-IN";
    r.interimResults = true;
    r.onresult = ({ results }) => {
      const text = Array.from(results, (result) => result[0]!.transcript).join("");
      onText(text, results[results.length - 1]!.isFinal);
    };
    r.onerror = ({ error }) => {
      if (error === "not-allowed") onProblem("The microphone is blocked. Allow it in your browser's site settings, then try again.");
    };
    r.onend = () => setListening(false);
    recognition.current = r;
    r.start();
    setListening(true);
  }

  return { supported, listening, toggle };
}

export function speak(text: string): void {
  const utterance = new SpeechSynthesisUtterance(text.replace(/[*#]/g, "").replace(/₹(\d+)/g, "$1 rupees").replace(/^- /gm, ""));
  utterance.lang = "en-IN";
  speechSynthesis.cancel();
  speechSynthesis.speak(utterance);
}
