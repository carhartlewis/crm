import { Option, Schema } from "effect";

const decodeText = Schema.decodeUnknownOption(Schema.String);

const decodeError = Schema.decodeUnknownOption(Schema.Struct({ message: Schema.String }));

/**
 * The message from anything a `catch` can hold. A thrown value is unknown by construction: the
 * OS can throw an `Error`, a dependency can reject with a string, and a rejection can carry
 * nothing at all. Decoding it here keeps every log line and every piece of evidence one shape.
 */
export const thrownMessage: (thrown: Parameters<typeof decodeText>[0]) => string = (thrown) =>
  Option.getOrElse(
    Option.orElse(decodeText(thrown), () =>
      Option.map(decodeError(thrown), (error) => error.message),
    ),
    () => "The operation failed without a message.",
  );
