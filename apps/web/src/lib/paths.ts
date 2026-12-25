const PROJECT_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** The ID becomes a part of API addresses, so a link must not be able to put anything else there. */
export const isProjectId = (id: string | null): id is string => id !== null && PROJECT_ID.test(id);

export const projectPath = (id: string) => `/project?id=${id}`;
