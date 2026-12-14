#ifndef KEYRING_H
#define KEYRING_H

typedef enum { CHAT_API_KEY, CHATGPT_VAULT, AUDIO_API_KEY } Credential;
// Read returns an owned string or NULL. Writing NULL deletes the credential.
char *keyring_read(Credential id);
int keyring_write(Credential id, const char *value);

#endif
