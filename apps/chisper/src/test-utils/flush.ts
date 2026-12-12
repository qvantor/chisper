// lets the tasks queued so far run (a microtask of the models, a message of a stub)
export const flush = () => new Promise((resolve) => setTimeout(resolve));
