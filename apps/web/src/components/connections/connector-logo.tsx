export function ConnectorLogo({
  logo,
  name,
  whiteDisc = false,
}: {
  logo: string | null;
  name: string;
  whiteDisc?: boolean;
}) {
  return (
    <div
      className={
        whiteDisc
          ? "size-10 shrink-0 overflow-hidden rounded-full bg-white"
          : "size-10 shrink-0 overflow-hidden rounded-lg"
      }
    >
      {logo ? (
        <img
          src={logo}
          alt=""
          width={40}
          height={40}
          className={whiteDisc ? "size-full object-contain p-2" : "size-full object-contain"}
        />
      ) : (
        <span className="flex size-full items-center justify-center bg-muted font-medium text-muted-foreground">
          {name.slice(0, 1)}
        </span>
      )}
    </div>
  );
}
