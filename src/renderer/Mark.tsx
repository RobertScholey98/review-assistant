const owl = new URL("../../assets/owl.png", import.meta.url).href;

export function Mark({ size }: { size: 16 | 20 }) {
  return <img src={owl} width={size} height={size} className="shrink-0" alt="" draggable={false} data-mark />;
}
