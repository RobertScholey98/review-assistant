const icon = new URL("../../assets/icon.svg", import.meta.url).href;

export function Mark({ size }: { size: 16 | 20 }) {
  return <img src={icon} width={size} height={size} className="shrink-0" alt="" draggable={false} data-mark />;
}
