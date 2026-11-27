/** The phone's built-in voice (Web Speech API): zero download, very low power, works offline. */

export function systemVoices(lang = 'en'): SpeechSynthesisVoice[] {
  if (!('speechSynthesis' in window)) return [];
  const all = speechSynthesis.getVoices().filter((v) => v.lang.toLowerCase().startsWith(lang));
  // Higher-quality voices first: Apple's "Premium"/"Enhanced", then Google's network-free voices.
  const score = (v: SpeechSynthesisVoice) =>
    (/premium/i.test(v.name) ? 4 : 0) + (/enhanced|neural|natural/i.test(v.name) ? 3 : 0) + (v.localService ? 1 : 0) + (v.default ? 0.5 : 0);
  return all.sort((a, b) => score(b) - score(a));
}

export function voicesReady(): Promise<void> {
  if (!('speechSynthesis' in window)) return Promise.resolve();
  if (speechSynthesis.getVoices().length) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => resolve();
    speechSynthesis.addEventListener('voiceschanged', done, { once: true });
    setTimeout(done, 1500);
  });
}

export class SystemVoice {
  private current: SpeechSynthesisUtterance | null = null;
  voiceName = '';

  get available(): boolean {
    return 'speechSynthesis' in window;
  }

  speak(text: string, rate: number): Promise<'done' | 'cancelled'> {
    return new Promise((resolve) => {
      const u = new SpeechSynthesisUtterance(text);
      const voices = systemVoices();
      u.voice = voices.find((v) => v.name === this.voiceName) ?? voices[0] ?? null;
      u.rate = Math.min(2, Math.max(0.5, rate));
      let settled = false;
      const finish = (r: 'done' | 'cancelled') => {
        if (settled) return;
        settled = true;
        resolve(r);
      };
      u.onend = () => finish(this.current === u ? 'done' : 'cancelled');
      u.onerror = () => finish('cancelled');
      this.current = u;
      speechSynthesis.speak(u);
    });
  }

  stop(): void {
    this.current = null;
    speechSynthesis.cancel();
  }
}
