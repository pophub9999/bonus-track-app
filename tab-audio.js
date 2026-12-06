const TUNINGS = {
  bass: { 4: [43, 38, 33, 28], 5: [43, 38, 33, 28, 23], 6: [48, 43, 38, 33, 28, 23] },
  guitar: { 6: [64, 59, 55, 50, 45, 40], 7: [64, 59, 55, 50, 45, 40, 35], 8: [64, 59, 55, 50, 45, 40, 35, 30] },
};
const NOTE_OFFSETS = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const CYMBALS = ['HH', 'Crash', 'Ride', 'China'];

export function noteMidi(note) {
  const match = /^([A-G])([#♯b♭]?)(-?\d)$/i.exec(note.trim());
  if (!match) return null;
  const [, name, accidental, octave] = match;
  const shift = !accidental ? 0 : ['#', '♯'].includes(accidental) ? 1 : -1;
  const midi = 12 * (Number(octave) + 1) + NOTE_OFFSETS[name.toUpperCase()] + shift;
  return midi >= 0 && midi <= 127 ? midi : null;
}

export function stringTuning(instrument, count, label) {
  const annotated = label?.split('·').map(noteMidi).reverse();
  if (annotated?.length === count && annotated.every((note) => note !== null)) return annotated;
  return TUNINGS[instrument]?.[count] ?? [];
}

export function fretMidi(value, openString) {
  const match = /^(\d{1,2})(?:[/\\](?:\d{1,2})?)?$/.exec(value.trim());
  if (!match || openString == null || Number(match[1]) > 36) return null;
  return openString + Number(match[1]);
}

let audio;
let noise;

function withAudio(play) {
  const AudioContext = globalThis.AudioContext || globalThis.webkitAudioContext;
  if (!AudioContext) return;

  try {
    audio ??= new AudioContext();
    if (audio.state === 'running') play(audio);
    else audio.resume().then(() => play(audio)).catch(() => {});
  } catch {
    // Sound preview is optional and should never interrupt tab editing.
  }
}

function envelope(context, source, start, duration, volume) {
  const gain = context.createGain();
  gain.gain.setValueAtTime(volume, start);
  gain.gain.exponentialRampToValueAtTime(0.001, start + duration);
  source.connect(gain).connect(context.destination);
  source.start(start);
  source.stop(start + duration);
  source.onended = () => { source.disconnect(); gain.disconnect(); };
}

function tone(context, start, frequency, duration, volume, type, endFrequency = frequency) {
  const oscillator = context.createOscillator();
  oscillator.type = type;
  oscillator.frequency.setValueAtTime(frequency, start);
  if (endFrequency !== frequency) oscillator.frequency.exponentialRampToValueAtTime(endFrequency, start + duration);
  envelope(context, oscillator, start, duration, volume);
}

export function playNote(midi, instrument) {
  if (midi == null) return;
  withAudio((context) => {
    const frequency = 440 * 2 ** ((midi - 69) / 12);
    tone(context, context.currentTime, frequency, 0.42, 0.20, 'triangle');
    if (instrument === 'guitar') tone(context, context.currentTime, frequency * 2, 0.16, 0.04, 'sine');
  });
}

function noiseHit(context, start, frequency, duration, volume) {
  if (!noise) {
    noise = context.createBuffer(1, context.sampleRate, context.sampleRate);
    const samples = noise.getChannelData(0);
    for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1;
  }
  const source = context.createBufferSource();
  const filter = context.createBiquadFilter();
  source.buffer = noise;
  filter.type = 'highpass';
  filter.frequency.value = frequency;
  const gain = context.createGain();
  gain.gain.setValueAtTime(volume, start);
  gain.gain.exponentialRampToValueAtTime(0.001, start + duration);
  source.connect(filter).connect(gain).connect(context.destination);
  source.start(start);
  source.stop(start + duration);
  source.onended = () => { source.disconnect(); filter.disconnect(); gain.disconnect(); };
}

export function playDrum(label, mark) {
  if (!mark) return;
  withAudio((context) => {
    function hit(start, strength) {
      if (CYMBALS.includes(label)) {
        const closed = label === 'HH' && mark !== 'o';
        noiseHit(context, start, closed ? 6800 : 4500, closed ? 0.065 : 0.32, 0.27 * strength);
      } else if (label === 'Snare') {
        noiseHit(context, start, 1250, 0.16, 0.42 * strength);
        tone(context, start, 175, 0.09, 0.12 * strength, 'triangle');
      } else {
        const pitch = { Kick: 116, T1: 230, T2: 190, T3: 155, FT: 140 }[label] ?? 180;
        tone(context, start, pitch, 0.19, 0.38 * strength, 'sine', pitch * 0.49);
      }
    }
    const start = context.currentTime;
    if (mark === 'f') hit(start, 0.4);
    hit(start + (mark === 'f' ? 0.028 : 0), mark === 'g' ? 0.35 : 1);
  });
}
