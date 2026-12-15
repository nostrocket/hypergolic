/** Message transport available to a verified guest capability binding. */
export type GuestBindingTransport = {
  send(value: object): void;
  listen(callback: (value: unknown) => void): () => void;
};
