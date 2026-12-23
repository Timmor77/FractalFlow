// Control panel (bottom of the screen): palettes, c picker (mini Mandelbrot),
// PNG export, reset. Pure DOM; it only surfaces callbacks to main.ts, which
// owns the state and triggers renders.

import { PALETTES, paletteGradientCss } from "./palettes";
import { createMandelbrotPicker } from "./mandelbrotPicker";
import { EXPORT_SIZES, DEFAULT_EXPORT_SIZE } from "../core/config";
import type { Depth } from "../core/depth";
import { formatPowerOfTen, parseDepth } from "../core/depth";
import type { FractalSet } from "../core/viewport";

export type ControlPanelOptions = {
  initialPalette: number;
  initialC: { x: number; y: number };
  initialFractal: FractalSet;
  onSelectFractal: (fractal: FractalSet) => void;
  onSelectPalette: (index: number) => void;
  onPickC: (cx: number, cy: number) => void;
  initialRelief: boolean;
  onToggleRelief: () => void;
  // The user asked for a view height of 10^-depth.
  onPickDepth: (depth: bigint) => void;
  // Dive button: starts the autopilot, or stops it.
  onToggleDive: () => void;
  // Fly to the small copy of the Mandelbrot set nearest to the middle of the view.
  onVisitCopy: () => void;
  // Save button: starts an export, or cancels the one in progress.
  onSave: () => void;
  onCancelSave: () => void;
  onReset: () => void;
  onCopyLink: () => void;
};

export type ControlPanel = {
  element: HTMLElement;
  // Small floating button that shows/hides the panel. The CSS only displays
  // it on small (mobile) screens, where the full panel would cover the view.
  toggleElement: HTMLElement;
  // Longest side (px) currently selected for the export.
  getExportSide(): number;
  // Switches the save button between "Save image" and "Cancel" while the
  // image is generated.
  setSaving(saving: boolean): void;
  // Progress of the export in progress, 0..1, shown on the button.
  setSaveProgress(fraction: number): void;
  // Brief visual feedback after the link is copied.
  flashCopied(): void;
  // Syncs the display (fields + marker) with a c coming from outside
  // (e.g. restoring a shared link). Does not trigger onPickC.
  setC(cx: number, cy: number): void;
  // Shows how deep the camera is.
  setDepth(depth: Depth): void;
  // Syncs the light switch. Does not trigger onToggleRelief.
  setRelief(on: boolean): void;
  // Switches the dive button between "Dive" and "Stop".
  setDiving(diving: boolean): void;
  // Syncs the choice of the set. Does not trigger onSelectFractal.
  setFractal(fractal: FractalSet): void;
  // Syncs the active palette swatch. Does not trigger onSelectPalette.
  setPalette(index: number): void;
};

const FRACTAL_SETS: { id: FractalSet; label: string }[] = [
  { id: "julia", label: "Julia" },
  { id: "mandelbrot", label: "Mandelbrot" },
];

// Depths one click away.
const DEPTH_PRESETS = [
  { label: "100", text: "100", title: "A view height of 1e-100" },
  { label: "1000", text: "1000", title: "A view height of 1e-1000" },
  { label: "million", text: "1000000", title: "Ten to the minus one million" },
  { label: "billion", text: "1000000000", title: "Ten to the minus one billion" },
  { label: "googol", text: "10^100", title: "Magnified a googolplex times: ten to the googol" },
];

export function createControlPanel(opts: ControlPanelOptions): ControlPanel {
  const element = document.createElement("div");
  element.className = "control-panel";

  // --- Mobile show/hide toggle ---
  // On phones the panel starts hidden behind this button: the fractal is the
  // point, not the controls. Desktop never sees the button (CSS) and the
  // panel stays visible there whatever the class says.
  const toggle = document.createElement("button");
  toggle.className = "panel-toggle";
  toggle.setAttribute("aria-label", "Show or hide the controls");
  toggle.textContent = "🎛";
  if (window.matchMedia("(max-width: 640px), (max-height: 600px)").matches) {
    element.classList.add("panel-hidden");
  }
  toggle.addEventListener("click", () => {
    element.classList.toggle("panel-hidden");
  });

  // --- Which set ---
  const setRow = document.createElement("div");
  setRow.className = "set-row";
  const setButtons = FRACTAL_SETS.map(({ id, label }) => {
    const button = document.createElement("button");
    button.className = "set-button";
    button.textContent = label;
    button.addEventListener("click", () => {
      setFractal(id);
      opts.onSelectFractal(id);
    });
    setRow.appendChild(button);
    return { id, button };
  });
  element.appendChild(setRow);

  // --- Palettes section ---
  const palSection = document.createElement("div");
  palSection.className = "panel-section";
  palSection.appendChild(makeLabel("Palette"));

  const swatches = document.createElement("div");
  swatches.className = "swatches";
  const swatchButtons: HTMLButtonElement[] = [];
  PALETTES.forEach((palette, index) => {
    const button = document.createElement("button");
    button.className = "swatch";
    button.title = palette.name;
    // The swatch is a gradient with no text: name it for screen readers.
    button.setAttribute("aria-label", `${palette.name} palette`);
    button.style.backgroundImage = paletteGradientCss(palette);
    button.addEventListener("click", () => {
      markActiveSwatch(index);
      opts.onSelectPalette(index);
    });
    swatchButtons.push(button);
    swatches.appendChild(button);
  });
  palSection.appendChild(swatches);

  const reliefButton = document.createElement("button");
  reliefButton.className = "action-button relief-button";
  reliefButton.innerHTML = "Relief <kbd>L</kbd>";
  reliefButton.addEventListener("click", () => opts.onToggleRelief());
  const setRelief = (on: boolean): void => {
    reliefButton.classList.toggle("active", on);
    reliefButton.setAttribute("aria-pressed", String(on));
  };
  setRelief(opts.initialRelief);
  palSection.appendChild(reliefButton);
  element.appendChild(palSection);

  // Highlights the selected swatch, visually and for assistive technology.
  function markActiveSwatch(active: number): void {
    swatchButtons.forEach((b, i) => {
      b.classList.toggle("active", i === active);
      b.setAttribute("aria-pressed", String(i === active));
    });
  }
  markActiveSwatch(opts.initialPalette);

  // --- c picker section (mini Mandelbrot + manual input) ---
  const cSection = document.createElement("div");
  cSection.className = "panel-section";
  cSection.appendChild(makeLabel("Parameter c — drag or type"));

  // c input fields (real + imaginary parts).
  const reInput = makeNumberInput("Real part of c");
  const imInput = makeNumberInput("Imaginary part of c");

  // c in full precision. The fields only show four decimals, so they are read
  // back one at a time, when edited: typing an imaginary part must not round
  // the real part that came with a shared link.
  const c = { x: opts.initialC.x, y: opts.initialC.y };

  // The map updates the fields while dragging.
  const picker = createMandelbrotPicker((cx, cy) => {
    c.x = cx;
    c.y = cy;
    reInput.value = cx.toFixed(4);
    imInput.value = cy.toFixed(4);
    opts.onPickC(cx, cy);
  });
  cSection.appendChild(picker.element);

  // Manual input updates the map (marker) and the fractal.
  const applyFromInput = (input: HTMLInputElement, part: "x" | "y"): void => {
    const value = parseFloat(input.value);
    if (Number.isFinite(value)) {
      c[part] = value;
      picker.setC(c.x, c.y);
      opts.onPickC(c.x, c.y);
    }
  };
  reInput.addEventListener("input", () => applyFromInput(reInput, "x"));
  imInput.addEventListener("input", () => applyFromInput(imInput, "y"));

  const cInputs = document.createElement("div");
  cInputs.className = "c-inputs";
  cInputs.append(makeSpan("c ="), reInput, makeSpan("+"), imInput, makeSpan("i"));
  cSection.appendChild(cInputs);
  element.appendChild(cSection);

  // Initial state: fields + marker.
  reInput.value = opts.initialC.x.toFixed(4);
  imInput.value = opts.initialC.y.toFixed(4);
  picker.setC(opts.initialC.x, opts.initialC.y);

  // --- Depth section (autopilot, and straight to any depth) ---
  const depthSection = document.createElement("div");
  depthSection.className = "panel-section";
  const depthLabel = makeLabel("");
  depthSection.appendChild(depthLabel);

  const diveButton = document.createElement("button");
  diveButton.className = "action-button dive-button";
  diveButton.addEventListener("click", () => opts.onToggleDive());
  const setDiving = (diving: boolean): void => {
    const label = diving ? "Stop" : "Dive, endlessly";
    if (diveButton.textContent !== label) {
      diveButton.textContent = label;
      diveButton.setAttribute("aria-pressed", String(diving));
    }
  };
  setDiving(false);
  depthSection.appendChild(diveButton);

  const copyVisitButton = document.createElement("button");
  copyVisitButton.className = "action-button";
  copyVisitButton.innerHTML = "Nearest mini-Mandelbrot <kbd>M</kbd>";
  copyVisitButton.title = "Finds the small copy of the set nearest to the middle, and flies there";
  copyVisitButton.addEventListener("click", () => opts.onVisitCopy());
  depthSection.appendChild(copyVisitButton);

  // A form, so that Enter works.
  const depthForm = document.createElement("form");
  depthForm.className = "depth-row";
  const depthInput = document.createElement("input");
  depthInput.className = "c-input depth-input";
  depthInput.placeholder = "1000";
  depthInput.setAttribute("inputmode", "text");
  depthInput.setAttribute(
    "aria-label",
    "Depth: the view height will be ten to the minus this. 1000, 1e6 or 10^100, for instance",
  );
  const goButton = document.createElement("button");
  goButton.className = "action-button";
  goButton.textContent = "Go";
  depthForm.append(makeSpan("10^−"), depthInput, goButton);
  depthForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const depth = parseDepth(depthInput.value);
    depthInput.setAttribute("aria-invalid", String(depth === null));
    if (depth !== null) {
      opts.onPickDepth(depth);
    }
  });
  depthSection.appendChild(depthForm);

  const presets = document.createElement("div");
  presets.className = "depth-presets";
  for (const { label, text, title } of DEPTH_PRESETS) {
    const button = document.createElement("button");
    button.className = "depth-preset";
    button.textContent = label;
    button.title = title;
    button.addEventListener("click", () => {
      depthInput.value = text;
      depthForm.requestSubmit();
    });
    presets.appendChild(button);
  }
  depthSection.appendChild(presets);
  element.appendChild(depthSection);

  // --- Buttons ---
  const actions = document.createElement("div");
  actions.className = "panel-actions";

  // Save button + export size, side by side.
  const saveRow = document.createElement("div");
  saveRow.className = "save-row";

  const saveLabel = "Save image <kbd>S</kbd>";
  let saving = false;
  const saveButton = document.createElement("button");
  saveButton.className = "action-button primary";
  saveButton.innerHTML = saveLabel;
  saveButton.addEventListener("click", () => {
    if (saving) {
      opts.onCancelSave();
    } else {
      opts.onSave();
    }
  });

  const sizeSelect = document.createElement("select");
  sizeSelect.className = "size-select";
  sizeSelect.setAttribute("aria-label", "Export size (longest side)");
  EXPORT_SIZES.forEach((size, index) => {
    const option = document.createElement("option");
    option.value = String(size.side);
    option.textContent = size.label;
    option.selected = index === DEFAULT_EXPORT_SIZE;
    sizeSelect.appendChild(option);
  });

  saveRow.append(saveButton, sizeSelect);
  actions.appendChild(saveRow);

  const copyLabel = "Copy link";
  const copyButton = document.createElement("button");
  copyButton.className = "action-button";
  copyButton.textContent = copyLabel;
  copyButton.addEventListener("click", () => opts.onCopyLink());

  const resetButton = document.createElement("button");
  resetButton.className = "action-button";
  resetButton.innerHTML = "Reset <kbd>R</kbd>";
  resetButton.addEventListener("click", () => opts.onReset());

  const linkRow = document.createElement("div");
  linkRow.className = "save-row";
  linkRow.append(copyButton, resetButton);
  actions.appendChild(linkRow);

  element.appendChild(actions);

  // The c of a Julia set means nothing for the Mandelbrot set, which has them all.
  const setFractal = (fractal: FractalSet): void => {
    for (const { id, button } of setButtons) {
      button.classList.toggle("active", id === fractal);
      button.setAttribute("aria-pressed", String(id === fractal));
    }
    cSection.hidden = fractal === "mandelbrot";
    copyVisitButton.hidden = fractal !== "mandelbrot";
  };
  setFractal(opts.initialFractal);

  let copyTimer: number | null = null;

  const setC = (cx: number, cy: number): void => {
    c.x = cx;
    c.y = cy;
    reInput.value = cx.toFixed(4);
    imInput.value = cy.toFixed(4);
    picker.setC(cx, cy);
  };

  return {
    element,
    toggleElement: toggle,
    setC,
    setPalette: markActiveSwatch,
    setDepth(depth: Depth): void {
      const text = `Depth: ${formatPowerOfTen(depth, -1, 1)}`;
      if (depthLabel.textContent !== text) {
        depthLabel.textContent = text;
      }
    },
    setDiving,
    setRelief,
    setFractal,
    getExportSide: () => Number(sizeSelect.value),
    setSaving(next: boolean): void {
      saving = next;
      sizeSelect.disabled = next;
      if (next) {
        saveButton.textContent = "Rendering… (cancel)";
      } else {
        saveButton.innerHTML = saveLabel;
      }
    },
    setSaveProgress(fraction: number): void {
      if (saving) {
        saveButton.textContent = `Rendering ${Math.round(fraction * 100)}% (cancel)`;
      }
    },
    flashCopied(): void {
      copyButton.textContent = "Link copied!";
      if (copyTimer !== null) {
        clearTimeout(copyTimer);
      }
      copyTimer = window.setTimeout(() => {
        copyButton.textContent = copyLabel;
        copyTimer = null;
      }, 1400);
    },
  };
}

function makeLabel(text: string): HTMLElement {
  const label = document.createElement("div");
  label.className = "panel-label";
  label.textContent = text;
  return label;
}

function makeNumberInput(label: string): HTMLInputElement {
  const input = document.createElement("input");
  input.type = "number";
  input.setAttribute("aria-label", label);
  input.step = "0.001";
  input.className = "c-input";
  return input;
}

function makeSpan(text: string): HTMLSpanElement {
  const span = document.createElement("span");
  span.textContent = text;
  return span;
}
