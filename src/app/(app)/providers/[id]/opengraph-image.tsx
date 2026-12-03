import { getProviderSocialImageData } from "@/lib/social-image-data";
import { renderSocialImage, SOCIAL_IMAGE_SIZE } from "@/lib/social-image";

export const alt = "FreeAI.today provider page social preview";
export const size = SOCIAL_IMAGE_SIZE;
export const contentType = "image/png";
export const dynamic = "force-dynamic";

export default async function OpenGraphImage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return renderSocialImage(getProviderSocialImageData(id));
}
