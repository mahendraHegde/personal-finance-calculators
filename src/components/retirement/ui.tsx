import { Info, Trash2 } from "lucide-react";
import { useContext, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ReportToDialog } from "../../features/portfolio/ui/number-fields";
import { numberProblem, readNumber } from "../../lib/util/number";
import { inputCls, labelCls, placeTooltip, signChanged, stepped } from "./format";
import { HELP } from "./help";

// ⓘ button with a plain-language explanation.  Opens on hover, keyboard
// focus or tap; closes on Escape, blur, mouse leave or a tap elsewhere.  The
// bubble is fixed-positioned and kept entirely inside the viewport: it is
// measured after rendering and opens below its button if it fits, else
// above, else is clamped to the screen (scrolling inside if it is taller
// than the screen).  It follows its button when the page scrolls (focusing
// an off-screen ⓘ scrolls it into view).
const TIP_MARGIN = 8;
const TIP_GAP = 4;
const TIP_MAX_WIDTH = 288;

interface TipAnchor {
  left: number;
  width: number;
  top: number; // button top
  bottom: number; // button bottom
  maxHeight: number; // visible viewport height minus margins
}

export function InfoTip({
  text,
  label,
  large = false,
}: {
  text: ReactNode;
  label?: string;
  /** A tap area about 44 px square around the icon, for touch screens, without taking more
   *  room in the line (negative margins). */
  large?: boolean;
}) {
  const [anchor, setAnchor] = useState<TipAnchor | null>(null);
  const [top, setTop] = useState<number | null>(null);
  const [hovered, setHovered] = useState(false);
  const wrap = useRef<HTMLSpanElement>(null);
  const bubble = useRef<HTMLSpanElement>(null);
  const id = useId();
  const show = () => {
    const r = wrap.current?.getBoundingClientRect();
    if (!r) return;
    const vw = document.documentElement.clientWidth || window.innerWidth;
    const width = Math.min(TIP_MAX_WIDTH, vw - 2 * TIP_MARGIN);
    const left = Math.min(Math.max(TIP_MARGIN, r.left), vw - width - TIP_MARGIN);
    // innerHeight is the visible viewport (excludes a mobile toolbar, unlike
    // CSS 100vh).
    setAnchor({ left, width, top: r.top, bottom: r.bottom, maxHeight: window.innerHeight - 2 * TIP_MARGIN });
    setTop(null); // re-measure before it is shown
  };
  const hide = () => {
    setAnchor(null);
    setTop(null);
  };
  const open = anchor !== null;

  // Place vertically once the bubble's real height is known (runs before
  // paint, so it never flashes in the wrong place).
  useLayoutEffect(() => {
    if (!anchor || top !== null || !bubble.current) return;
    setTop(
      placeTooltip(anchor.top, anchor.bottom, bubble.current.offsetHeight, window.innerHeight, TIP_MARGIN, TIP_GAP),
    );
  }, [anchor, top]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") hide();
    };
    const onPointer = (e: PointerEvent) => {
      if (!wrap.current?.contains(e.target as Node)) hide();
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    window.addEventListener("scroll", show, true);
    window.addEventListener("resize", show);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
      window.removeEventListener("scroll", show, true);
      window.removeEventListener("resize", show);
    };
  }, [open]);

  // When the help goes away under the mouse (Escape), the browser doesn't say that the mouse left.
  useEffect(() => {
    if (!hovered) return;
    const onMove = (e: MouseEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setHovered(false);
    };
    document.addEventListener("mousemove", onMove);
    return () => document.removeEventListener("mousemove", onMove);
  }, [hovered]);

  return (
    <span
      ref={wrap}
      className="relative inline-flex align-middle"
      // When the mouse moves on it, once until it leaves. Not when the ⓘ comes up under a mouse that
      // rests, as in a window that opens there: nobody asked for the help then (BUG-175).
      onMouseMove={(e) => {
        if (hovered || (e.movementX === 0 && e.movementY === 0)) return;
        setHovered(true);
        show();
      }}
      onMouseLeave={() => {
        setHovered(false);
        hide();
      }}
      // Close when focus leaves the ⓘ AND its bubble.  Tabbing into a bubble
      // taller than the screen lets arrow keys scroll it.
      onBlur={(e) => {
        if (!wrap.current?.contains(e.relatedTarget as Node | null)) hide();
      }}
    >
      <button
        type="button"
        aria-label={label ? `What is "${label}"?` : "More information"}
        aria-describedby={open ? id : undefined}
        aria-expanded={open}
        onClick={show}
        onFocus={show}
        className={`${large ? "-mx-3 -my-3.5 h-11 w-11" : "ml-1 h-4 w-4"} inline-flex shrink-0 items-center justify-center rounded-full text-gray-400 hover:text-blue-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400`}
      >
        <Info size={13} aria-hidden />
      </button>
      {anchor && (
        <span
          ref={bubble}
          role="tooltip"
          id={id}
          style={{
            left: anchor.left,
            top: top ?? anchor.bottom + TIP_GAP,
            width: anchor.width,
            maxHeight: anchor.maxHeight,
            visibility: top === null ? "hidden" : "visible",
          }}
          className="fixed z-50 overflow-y-auto whitespace-normal rounded-md bg-gray-900 px-3 py-2 text-left text-xs font-normal normal-case leading-snug tracking-normal text-white shadow-lg"
        >
          {text}
        </span>
      )}
    </span>
  );
}

// Label + optional ⓘ + control.  The ⓘ sits outside the <label> so tapping
// it doesn't focus the input.
export function Field({
  label,
  help,
  className,
  labelClassName = labelCls,
  children,
}: {
  label: ReactNode;
  help?: ReactNode;
  className?: string;
  labelClassName?: string;
  children: (id: string) => ReactNode;
}) {
  const id = useId();
  return (
    <div className={className}>
      <div className="mb-1 flex min-h-4 items-center">
        <label htmlFor={id} className={labelClassName}>
          {label}
        </label>
        {help && <InfoTip text={help} label={typeof label === "string" ? label : undefined} />}
      </div>
      {children(id)}
    </div>
  );
}

// A number as it is typed. Text that can't be read as one (a comma, above all) stays in the box with a
// message under it, and the plan goes on with the last number that could be read. Empty means 0, or
// nothing where the number is optional.
export function NumberBox({
  id,
  name,
  value,
  empty,
  onChange,
  step,
  min,
  max,
  signed = false,
  placeholder,
  className = inputCls,
}: {
  id: string;
  /** What the box is called where it stands in the way of a button (`unreadableText`). */
  name: string;
  value: number | undefined;
  empty: number | undefined;
  onChange: (v: number | undefined) => void;
  step?: string;
  min?: number;
  max?: number;
  /** It can be below 0. A touch screen then shows a "+/−" button under the box while it is typed in:
   *  the iPhone's number keypad has no minus key. */
  signed?: boolean;
  placeholder?: string;
  className?: string;
}) {
  const [typed, setTyped] = useState({ text: value === undefined ? "" : String(value), value });
  // Changed from elsewhere (an import, a reset): what was typed no longer stands for it.
  if (!Object.is(typed.value, value)) setTyped({ text: value === undefined ? "" : String(value), value });
  const [wholeKeyboard, setWholeKeyboard] = useState(false);
  const problem = numberProblem(typed.text);
  const toDialog = useContext(ReportToDialog);
  useLayoutEffect(() => {
    toDialog?.(id, problem === undefined ? undefined : name);
    return () => toDialog?.(id, undefined);
  }, [id, name, problem, toDialog]);
  const type = (text: string): void => {
    // The number keypad of some phones has a comma and no point: then the whole keyboard.
    if (text.includes(",")) setWholeKeyboard(true);
    const read = text.trim() === "" ? empty : readNumber(text);
    if (read === null) return setTyped({ text, value: typed.value });
    setTyped({ text, value: read });
    if (!Object.is(read, value)) onChange(read);
  };
  return (
    <div className="group/number">
      <div className="relative">
        <input
          id={id}
          type="text"
          inputMode={wholeKeyboard ? "text" : "decimal"}
          placeholder={placeholder}
          value={typed.text}
          aria-invalid={problem ? true : undefined}
          aria-describedby={problem ? `${id}-problem` : undefined}
          onChange={(e) => type(e.target.value)}
          onKeyDown={(e) => {
            if ((e.key !== "ArrowUp" && e.key !== "ArrowDown") || problem) return;
            e.preventDefault();
            type(stepped(typed.text, (e.key === "ArrowUp" ? 1 : -1) * Number(step ?? 1), min, max));
          }}
          className={problem ? className.replace("border-gray-300", "border-red-500") : className}
        />
        {signed && (
          <button
            type="button"
            aria-label={typed.text.trim().startsWith("-") ? `Make ${name || "it"} positive` : `Make ${name || "it"} negative`}
            // The box keeps the focus, so the keypad stays open.
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => type(signChanged(typed.text))}
            className="absolute inset-x-0 top-full z-10 mt-1 hidden h-11 rounded border border-gray-300 bg-white text-base font-medium text-gray-700 shadow-md pointer-coarse:group-focus-within/number:block"
          >
            +/−
          </button>
        )}
      </div>
      {problem && (
        <p
          id={`${id}-problem`}
          role="alert"
          // Below the button. A minus alone is a number that is still being typed.
          className={`mt-1 text-xs text-red-700 ${!signed ? "" : typed.text.trim() === "-" ? "pointer-coarse:group-focus-within/number:hidden" : "pointer-coarse:group-focus-within/number:mt-13"}`}
        >
          {problem}. Until then {value === undefined ? "it counts as empty" : `it counts as ${value}`}.
        </p>
      )}
    </div>
  );
}

export function NumberField({
  label,
  help,
  value,
  onChange,
  step,
  min,
  signed,
  max,
  placeholder,
  className,
  labelClassName,
}: {
  label: ReactNode;
  help?: ReactNode;
  value: number;
  onChange: (v: number) => void;
  step?: string;
  min?: number;
  signed?: boolean;
  max?: number;
  placeholder?: string;
  className?: string;
  labelClassName?: string;
}) {
  return (
    <Field label={label} help={help} className={className} labelClassName={labelClassName}>
      {(id) => (
        <NumberBox
          id={id}
          name={typeof label === "string" ? label : ""}
          step={step}
          min={min}
          signed={signed}
          max={max}
          placeholder={placeholder}
          value={value}
          empty={0}
          onChange={(v) => onChange(v ?? 0)}
        />
      )}
    </Field>
  );
}

// Optional number: empty stays empty (undefined), e.g. "use the default".
export function OptionalNumberField({
  label,
  help,
  value,
  onChange,
  step,
  min,
  signed,
  placeholder,
  className,
}: {
  label: ReactNode;
  help?: ReactNode;
  value: number | undefined;
  onChange: (v: number | undefined) => void;
  step?: string;
  min?: number;
  signed?: boolean;
  placeholder?: string;
  className?: string;
}) {
  return (
    <Field label={label} help={help} className={className}>
      {(id) => (
        <NumberBox
          id={id}
          name={typeof label === "string" ? label : ""}
          step={step}
          min={min}
          signed={signed}
          placeholder={placeholder}
          value={value}
          empty={undefined}
          onChange={onChange}
          className={`${inputCls} placeholder:text-gray-400`}
        />
      )}
    </Field>
  );
}

export function TextField({
  label,
  help,
  value,
  onChange,
  placeholder,
  className,
}: {
  label: ReactNode;
  help?: ReactNode;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  className?: string;
}) {
  return (
    <Field label={label} help={help} className={className}>
      {(id) => (
        <input
          id={id}
          type="text"
          value={value}
          placeholder={placeholder}
          onChange={(e) => onChange(e.target.value)}
          className={inputCls}
        />
      )}
    </Field>
  );
}

// Coloured card with a heading, an ⓘ and optional actions.
export function Section({
  title,
  help,
  helpLabel,
  tone,
  actions,
  children,
}: {
  title: ReactNode;
  help?: ReactNode;
  // Name read out for the ⓘ when the title isn't plain text.
  helpLabel?: string;
  tone: string; // e.g. "bg-green-50 text-green-800"
  actions?: ReactNode;
  children: ReactNode;
}) {
  const [bg, fg] = tone.split(" ");
  return (
    <div className={`${bg} rounded-lg p-4 sm:p-6`}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className={`flex items-center text-xl font-semibold ${fg}`}>
          {title}
          {help && <InfoTip text={help} label={helpLabel ?? (typeof title === "string" ? title : undefined)} />}
        </h2>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
      {children}
    </div>
  );
}

export function AddButton({
  onClick,
  tone,
  children,
}: {
  onClick: () => void;
  tone: string; // e.g. "bg-green-600 hover:bg-green-700"
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-3 py-1 text-sm text-white ${tone}`}
    >
      {children}
    </button>
  );
}

export function RemoveButton({
  onClick,
  disabled,
  name,
}: {
  onClick: () => void;
  disabled?: boolean;
  name: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="flex w-full justify-center rounded p-2 text-red-600 hover:bg-red-50 disabled:opacity-30 disabled:hover:bg-transparent"
      aria-label={`Remove ${name || "item"}`}
    >
      <Trash2 size={16} />
    </button>
  );
}

// One investment bucket row.  On phones the remove button sits next to the
// name and the numbers wrap to a second line; from `sm` up it's one line.
export function BucketRow({
  nameLabel,
  name,
  namePlaceholder,
  onName,
  middle,
  rate,
  onRate,
  rateHelp = HELP.returnAfterTax,
  volatilityHelp = HELP.volatility,
  volatility,
  onVolatility,
  defaultVolatility,
  onRemove,
  removeDisabled,
  children,
}: {
  nameLabel: string;
  name: string;
  namePlaceholder: string;
  onName: (v: string) => void;
  middle: ReactNode;
  rate: number;
  onRate: (v: number) => void;
  rateHelp?: string;
  volatilityHelp?: string;
  volatility: number | undefined;
  onVolatility: (v: number | undefined) => void;
  defaultVolatility: number;
  onRemove: () => void;
  removeDisabled?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className="mb-4 rounded-md border bg-white p-4">
      <div className="grid grid-cols-12 items-end gap-3">
        <TextField
          className="order-1 col-span-10 sm:order-none sm:col-span-4"
          label={nameLabel}
          value={name}
          onChange={onName}
          placeholder={namePlaceholder}
        />
        <div className="order-3 col-span-6 sm:order-none sm:col-span-3">{middle}</div>
        <NumberField
          className="order-4 col-span-3 sm:order-none sm:col-span-2"
          label="Return %"
          help={rateHelp}
          step="0.1"
          signed
          value={rate}
          onChange={onRate}
        />
        <OptionalNumberField
          className="order-5 col-span-3 sm:order-none sm:col-span-2"
          label="Volatility %"
          help={volatilityHelp}
          step="0.5"
          min={0}
          placeholder={String(defaultVolatility)}
          value={volatility}
          onChange={onVolatility}
        />
        <div className="order-2 col-span-2 sm:order-none sm:col-span-1">
          <RemoveButton onClick={onRemove} disabled={removeDisabled} name={name} />
        </div>
      </div>
      {children}
    </div>
  );
}

export function Metric({
  label,
  help,
  valueClass = "",
  children,
}: {
  label: string;
  help?: string;
  valueClass?: string;
  children: ReactNode;
}) {
  return (
    <div className="flex justify-between gap-2">
      <span className="flex items-center text-gray-700">
        {label}
        {help && <InfoTip text={help} label={label.replace(/:$/, "")} />}
      </span>
      <span className={`text-right font-semibold ${valueClass}`}>{children}</span>
    </div>
  );
}
