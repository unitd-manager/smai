import { MediaLibraryClient } from "@/components/media-library-client";

export const instant = false;

export default function GalleryPage() {
  return <MediaLibraryClient galleryMode />;
}
