const slug = encodeURIComponent;

export const personHref = (id: string, messageId?: string) =>
  `#people//${slug(id)}${messageId ? '/' + slug(messageId) : ''}`;
export const jobPersonHref = (jobId: string, messageId?: string) =>
  `#application/${slug(jobId)}/people${messageId ? '/' + slug(messageId) : ''}`;
export const postHref = (id: string) => `#posts/${slug(id)}`;
export const sourceHref = (id: string) => `#sources/${slug(id)}`;
