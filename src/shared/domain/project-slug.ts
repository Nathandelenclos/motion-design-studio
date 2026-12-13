export const projectSlugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const maxProjectSlugLength = 64;

export function isProjectSlug(slug: string): boolean {
  return slug.length <= maxProjectSlugLength && projectSlugPattern.test(slug);
}
