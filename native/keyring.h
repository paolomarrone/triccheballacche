#ifndef KEYRING_H
#define KEYRING_H

// One chat credential per user. Read returns an owned string or NULL.
char *keyring_read(void);
// NULL deletes the credential. Returns zero on success.
int keyring_write(const char *value);

#endif
