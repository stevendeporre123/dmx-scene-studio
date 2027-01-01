'use strict';

/** Fout die aan de gebruiker getoond mag worden. */
class UserError extends Error {
  constructor(message, statusCode = 409) {
    super(message);
    this.statusCode = statusCode;
  }
}

module.exports = { UserError };
