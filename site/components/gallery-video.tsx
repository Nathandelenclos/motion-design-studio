export function GalleryVideo({ slug, title, portrait = false }: {
  slug: string;
  title: string;
  portrait?: boolean;
}) {
  const media = `${process.env.PAGES_BASE_PATH ?? ""}/gallery-media/${slug}`;
  return (
    <>
      <video
        aria-label={title}
        className={portrait ? "h-auto w-full max-w-80" : "h-auto w-full max-w-[640px]"}
        width={portrait ? 360 : 640}
        height={portrait ? 640 : 360}
        controls
        playsInline
        preload="none"
        src={`${media}.mp4`}
        poster={`${media}.jpg`}
      >
        <track kind="captions" src={`${media}.vtt`} srcLang="en" label="English" />
      </video>
      <p>
        <a href={`https://github.com/Nathandelenclos/motion-design-studio/tree/main/examples/${slug}`}>
          View the {title} source project
        </a>
      </p>
    </>
  );
}
