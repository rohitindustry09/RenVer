/** Models worth suggesting, and whether one will fit in the memory a machine has. Client-safe and pure. */

export interface ModelSuggestion {
  name: string;
  label: string;
  /** About how much memory it needs while loaded, in MB. */
  ramMb: number;
  /** About how much disk the download takes, in MB. */
  diskMb: number;
  note: string;
}

/** Small ones first: they run on an ordinary computer without a graphics card. The figures are rounded estimates. */
export const SUGGESTED_MODELS: readonly ModelSuggestion[] = [
  { name: "gemma3:270m", label: "Gemma 3 270M", ramMb: 600, diskMb: 300, note: "Tiny and quick. Fine for simple tasks and testing." },
  { name: "gemma3:1b", label: "Gemma 3 1B", ramMb: 1400, diskMb: 820, note: "A good first choice on a computer with 8 GB of memory." },
  { name: "qwen2.5:0.5b", label: "Qwen 2.5 0.5B", ramMb: 900, diskMb: 400, note: "Very small, understands many languages." },
  { name: "llama3.2:1b", label: "Llama 3.2 1B", ramMb: 2000, diskMb: 1300, note: "Small and capable for its size." },
  { name: "qwen2.5:1.5b", label: "Qwen 2.5 1.5B", ramMb: 2200, diskMb: 990, note: "A step up in quality, still light." },
  { name: "llama3.2:3b", label: "Llama 3.2 3B", ramMb: 3500, diskMb: 2000, note: "Better answers; wants 8 GB of memory or more." },
  { name: "gemma3:4b", label: "Gemma 3 4B", ramMb: 5000, diskMb: 3300, note: "Good quality; wants plenty of free memory." },
  { name: "qwen2.5:7b", label: "Qwen 2.5 7B", ramMb: 7500, diskMb: 4700, note: "Large: needs a computer with 16 GB or a graphics card." },
];

export type MemoryFit = "fits" | "tight" | "too-big";

const WHOLE_MACHINE_MARGIN = 1.25;
const FREE_MARGIN = 1.1;
const MB_PER_GB = 1024;
const gb = (mb: number): string => `${(mb / MB_PER_GB).toFixed(1)} GB`;

/**
 * Whether a model of `ramMb` fits: comfortably (enough is free now), tightly (the machine is big enough but too little is
 * free right now), or not at all (the machine itself is too small once the system has its share).
 */
export function memoryFit(ramMb: number, freeMb: number, totalMb: number): { state: MemoryFit; message: string } {
  if (totalMb < ramMb * WHOLE_MACHINE_MARGIN) {
    return { state: "too-big", message: `Needs about ${gb(ramMb)} of memory, more than this machine can spare. Choose a smaller model.` };
  }
  if (freeMb < ramMb * FREE_MARGIN) {
    return { state: "tight", message: `Close other programs first: only ${gb(freeMb)} is free now and it needs about ${gb(ramMb)}.` };
  }
  return { state: "fits", message: "Fits in the memory that is free now." };
}
