/** A file input that a button opens with `ref.current.click()`: out of sight, out of the tab order and unnamed. */
export function HiddenFileInput(props: Omit<React.ComponentProps<"input">, "type">) {
  return <input {...props} type="file" className="visually-hidden" tabIndex={-1} aria-hidden />;
}
