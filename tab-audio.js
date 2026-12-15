const TUNINGS = {
  bass: { 4: [43, 38, 33, 28], 5: [43, 38, 33, 28, 23], 6: [48, 43, 38, 33, 28, 23] },
  guitar: { 6: [64, 59, 55, 50, 45, 40], 7: [64, 59, 55, 50, 45, 40, 35], 8: [64, 59, 55, 50, 45, 40, 35, 30] },
};
const NOTE_OFFSETS = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

export function noteMidi(note) {
  const match = /^([A-G])([#♯b♭]?)(-?\d)$/i.exec(note.trim());
  if (!match) return null;
  const [, name, accidental, octave] = match;
  const shift = !accidental ? 0 : ['#', '♯'].includes(accidental) ? 1 : -1;
  const midi = 12 * (Number(octave) + 1) + NOTE_OFFSETS[name.toUpperCase()] + shift;
  return midi >= 0 && midi <= 127 ? midi : null;
}

export function midiNoteName(midi) {
  const names = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  return names[midi % 12] + (Math.floor(midi / 12) - 1);
}

export function parseTuning(label, count) {
  const notes = label?.trim().split(/[\s·,]+/).map(noteMidi);
  return notes?.length === count && notes.every((note) => note !== null) ? notes : null;
}

export function stringTuning(instrument, count, label) {
  const notes = parseTuning(label, count);
  return notes ? notes.reverse() : TUNINGS[instrument]?.[count] ?? [];
}

export function tuningText(highToLow) {
  return [...highToLow].reverse().map(midiNoteName).join(' ');
}

export function sourceTuningText(label, count) {
  const notes = parseTuning(label, count);
  if (!notes) return '';
  if (notes[0] > notes.at(-1)) notes.reverse();
  return notes.map(midiNoteName).join(' ');
}

export function fretMidi(value, openString) {
  const match = /^(\d{1,2})(?:[/\\](?:\d{1,2})?)?$/.exec(value.trim());
  if (!match || openString == null || Number(match[1]) > 36) return null;
  return openString + Number(match[1]);
}

const SAMPLES = {
  bass: [25, 28, 31, 34, 40, 46, 52, 58, 64, 67],
  guitar: [37, 40, 45, 51, 57, 63, 69, 75, 81, 84],
  keys: [36, 48, 60, 72, 84],
};
// Pitch offsets measured on the sustained part of the recordings.
const SAMPLE_CENTS = {
  bass: { 25: 9, 28: 7, 31: -3 },
  guitar: { 57: -3, 75: -3 },
  keys: { 60: 5, 72: 4, 84: 7 },
};
const DRUM_SAMPLES = {
  Kick: 'kick', Snare: 'snare', HH: 'hat', Crash: 'crash', Ride: 'ride',
  China: 'crash-2', T1: 'tom', T2: 'tom', T3: 'floor-tom', FT: 'floor-tom', Tom: 'tom',
};
const TOM_RATES = { T1: 1.16, T2: 1, T3: 1.15 };
const buffers = new Map();
let audio;

export function supportsTabAudio() {
  return typeof (globalThis.AudioContext || globalThis.webkitAudioContext) === 'function';
}

async function audioContext() {
  const AudioContext = globalThis.AudioContext || globalThis.webkitAudioContext;
  if (!AudioContext) throw new Error('O browser não suporta a reprodução de áudio.');
  audio ??= new AudioContext();
  if (audio.state !== 'running') await audio.resume();
  return audio;
}

async function loadSample(context, name) {
  if (!buffers.has(name)) {
    const loading = fetch(`/audio/${name}.mp3`).then((response) => {
      if (!response.ok) throw new Error('Não foi possível carregar o som.');
      return response.arrayBuffer();
    }).then((data) => context.decodeAudioData(data)).catch((error) => {
      buffers.delete(name);
      throw error;
    });
    buffers.set(name, loading);
  }
  return buffers.get(name);
}

function pitchedSample(instrument, midi, endMidi = null) {
  const root = SAMPLES[instrument].reduce((closest, candidate) =>
    Math.abs(candidate - midi) < Math.abs(closest - midi) ? candidate : closest);
  const recordedPitch = root + (SAMPLE_CENTS[instrument][root] ?? 0) / 100;
  return {
    name: `${instrument}-${root}`,
    rate: 2 ** ((midi - recordedPitch) / 12),
    endRate: endMidi == null ? null : 2 ** ((endMidi - recordedPitch) / 12),
    volume: 0.65,
    pitched: true,
  };
}

function drumSamples(label, mark) {
  const key = label === 'HH' && mark === 'o' ? 'hat-open'
    : label === 'Snare' && mark === 'g' ? 'snare-soft' : DRUM_SAMPLES[label];
  if (!key || !mark) return [];
  const hit = { name: `drum-${key}`, rate: TOM_RATES[label] ?? 1, volume: mark === 'g' ? 0.32 : 0.75 };
  return mark === 'f' ? [{ ...hit, volume: 0.28 }, { ...hit, offset: 0.029 }] : [hit];
}

function scheduleSample(context, destination, buffer, hit, time, stepDuration) {
  const source = context.createBufferSource();
  const gain = context.createGain();
  const start = time + (hit.offset ?? 0);
  source.buffer = buffer;
  source.playbackRate.setValueAtTime(hit.rate, start);
  if (hit.endRate != null) {
    source.playbackRate.exponentialRampToValueAtTime(hit.endRate, start + Math.min(stepDuration, 0.22));
  }
  if (hit.pitched) {
    const hold = Math.max(0.10, stepDuration);
    gain.gain.setValueAtTime(hit.volume, start);
    gain.gain.setValueAtTime(hit.volume, start + hold);
    gain.gain.exponentialRampToValueAtTime(0.001, start + hold + 0.08);
  } else {
    gain.gain.value = hit.volume;
  }
  source.connect(gain).connect(destination);
  source.onended = () => { source.disconnect(); gain.disconnect(); };
  source.start(start);
  if (hit.pitched) source.stop(start + Math.max(0.1, stepDuration) + 0.08);
}

async function preview(hits) {
  try {
    const context = await audioContext();
    const samples = await Promise.all(hits.map((hit) => loadSample(context, hit.name)));
    const start = context.currentTime;
    hits.forEach((hit, index) => scheduleSample(context, context.destination, samples[index], hit, start, 0.65));
  } catch {
    // A failed preview should never interrupt tab editing.
  }
}

export function playNote(midi, instrument) {
  if (midi != null && SAMPLES[instrument]) void preview([pitchedSample(instrument, midi)]);
}

export function playDrum(label, mark) {
  const hits = drumSamples(label, mark);
  if (hits.length) void preview(hits);
}

export function tabPlaybackPlan({ sections, instrument, labels, tuning }) {
  const patterns = new Map(sections.filter((block) => !block.repeatOf).map((block) => [block.id, block]));
  const isDrum = instrument === 'drums';
  return sections.flatMap((section) => {
    const block = section.repeatOf ? patterns.get(section.repeatOf) : section;
    if (!Array.isArray(block?.cells)) return [];
    const size = isDrum && [8, 16].includes(block.drumSteps) ? block.drumSteps : 32;
    const stepsPerBeat = size === 8 ? 2 : 4;
    const steps = Array.from({ length: size }, (_, column) => labels.flatMap((label, row) => {
      const value = String(block.cells[row]?.[column] ?? '').trim();
      if (!value) return [];
      if (isDrum) return drumSamples(label, value);
      const midi = instrument === 'keys' ? noteMidi(value) : fretMidi(value, tuning[row]);
      if (midi == null) return [];
      const endFret = /[/\\](\d{1,2})$/.exec(value)?.[1];
      const endMidi = endFret ? fretMidi(endFret, tuning[row]) : null;
      return [pitchedSample(instrument, midi, endMidi)];
    }));
    if (!isDrum) {
      while (steps.length && !steps.at(-1).length) steps.pop();
    }
    const repeats = Number.isInteger(section.repetitions) ? Math.min(99, Math.max(1, section.repetitions)) : 1;
    return steps.length ? [{ steps, stepsPerBeat, repeats, blockId: section.id }] : [];
  });
}

function* tabSteps(plan, bpm) {
  let seconds = 0;
  for (const { steps, stepsPerBeat, repeats, blockId } of plan) {
    const duration = 60 / bpm / stepsPerBeat;
    for (let repeat = 0; repeat < repeats; repeat++) {
      for (const [step, hits] of steps.entries()) {
        yield { seconds, duration, hits, position: { blockId, step } };
        seconds += duration;
      }
    }
  }
}

export function storedPerformance(tab) {
  const performance = tab?.sections?.find((section) => section.type === 'tab-performance');
  const bpm = Number(tab?.sections?.find((section) => section.type === 'tab-tempo')?.bpm);
  if (!Array.isArray(performance?.events) || !performance.events.length || !(performance.duration > 0) || !(bpm >= 30 && bpm <= 300)) return null;
  return { ...performance, bpm };
}

const DRUM_MIDI = { 36: 'Kick', 38: 'Snare', 42: 'HH', 44: 'HH', 45: 'FT', 46: 'HH',
  47: 'T2', 49: 'Crash', 51: 'Ride', 57: 'China' };

export function startInstrumentMix(performances, isMuted, onFinish, onPosition) {
  const events = Object.entries(performances).flatMap(([instrument, part]) => {
    const beat = 60 / part.bpm;
    return part.events.flatMap(([offset, length, midi, mark]) => {
      if (!Number.isFinite(offset) || offset < 0 || !Number.isFinite(length) || length <= 0 ||
          !Number.isInteger(midi) || midi < 0 || midi > 127) return [];
      const hits = instrument === 'drums'
        ? drumSamples(DRUM_MIDI[midi], midi === 46 ? 'o' : mark || 'x')
        : [pitchedSample(instrument, midi)];
      return [{ instrument, seconds: offset * beat, duration: length * beat, hits, position: { offset } }];
    });
  });
  events.sort((left, right) => left.seconds - right.seconds);
  const duration = Math.max(...Object.values(performances).map((part) => part.duration * 60 / part.bpm));
  return playTimeline(events.values(), events.flatMap(({ hits }) => hits), onFinish, isMuted, duration, onPosition);
}

export function startTabPlayback(plan, bpm, onFinish, onPosition) {
  return playTimeline(tabSteps(plan, bpm), plan.flatMap(({ steps }) => steps.flat()), onFinish, undefined, 0, onPosition);
}

function playTimeline(iterator, allHits, onFinish, isMuted = () => false, duration = 0, onPosition) {
  let stopped = false;
  let timer;
  let output;
  const channels = new Map();
  function stop() {
    stopped = true;
    clearTimeout(timer);
    output?.disconnect();
  }

  async function begin() {
    const context = await audioContext();
    const sampleNames = new Set(allHits.map(({ name }) => name));
    const samples = new Map(await Promise.all([...sampleNames].map(async (name) =>
      [name, await loadSample(context, name)])));
    if (stopped) return;

    output = context.createDynamicsCompressor();
    output.connect(context.destination);
    let start = context.currentTime + 0.06;
    let next = iterator.next();
    let end = start + duration;
    const pendingPositions = [];

    function tick() {
      const now = context.currentTime;
      for (const [instrument, channel] of channels) {
        channel.gain.setTargetAtTime(isMuted(instrument) ? 0 : 1, now, 0.008);
      }
      // After a long browser stall, resume at the next unscheduled step.
      // Shift the remaining timeline so late notes keep their spacing.
      if (!next.done && start + next.value.seconds < now) {
        const delay = now + 0.03 - start - next.value.seconds;
        start += delay;
        end += delay;
      }
      while (!next.done && start + next.value.seconds < now + 0.5) {
        const { instrument, seconds, duration, hits, position } = next.value;
        const time = start + seconds;
        end = Math.max(end, time + duration);
        if (onPosition && position) pendingPositions.push({ time, position });
        if (instrument && !channels.has(instrument)) {
          const channel = context.createGain();
          channel.gain.value = isMuted(instrument) ? 0 : 1;
          channel.connect(output);
          channels.set(instrument, channel);
        }
        for (const hit of hits) {
          const buffer = samples.get(hit.name);
          scheduleSample(context, channels.get(instrument) ?? output, buffer, hit, Math.max(now, time), duration);
          const tail = buffer.duration / Math.min(hit.rate, hit.endRate ?? hit.rate);
          const length = hit.pitched ? Math.min(tail, Math.max(0.1, duration) + 0.08) : tail;
          end = Math.max(end, Math.max(now, time) + (hit.offset ?? 0) + length);
        }
        next = iterator.next();
      }
      let position;
      while (pendingPositions.length && pendingPositions[0].time <= now) {
        position = pendingPositions.shift().position;
      }
      if (position) onPosition(position);
      if (next.done && now >= end) {
        stop();
        onFinish();
      } else {
        timer = setTimeout(tick, 30);
      }
    }

    tick();
  }

  begin().catch((error) => {
    if (stopped) return;
    stop();
    onFinish(error);
  });
  return stop;
}
