// The picture of a cover (PackCover.astro) that doesn't load: from the site where the domain of the bucket fails
// (`data-fallback`), else hidden, its drawn cover under it shows. A script of the page, not a handler in the markup:
// the CSP of the site runs no inline script. Its error may come before the script runs: a picture that is complete
// with no pixels after its request started (its currentSrc: none yet for a lazy one below the fold, which a browser
// may call complete) failed already
const failed = (image: HTMLImageElement) => {
  const { fallback } = image.dataset;
  if (fallback) {
    delete image.dataset.fallback;
    image.src = fallback;
  } else image.hidden = true;
};

export const watchCovers = (root: ParentNode = document) => {
  const images = [...root.querySelectorAll<HTMLImageElement>('.cover img')];
  for (const image of images) {
    image.addEventListener('error', () => failed(image));
    if (image.complete && image.naturalWidth === 0 && image.currentSrc) failed(image);
  }
  return images.length;
};
