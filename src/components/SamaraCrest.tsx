export function SamaraCrest({ className = 'h-9 w-9' }: { className?: string }) {
  return (
    <img
      src="/assets/aistudio/Samara_University__Ethiopia__83e00507.png"
      alt="Samara University official logo"
      className={`${className} rounded-full object-contain bg-white`}
      draggable={false}
    />
  );
}
