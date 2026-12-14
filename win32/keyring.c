#include "native/keyring.h"
#include <windows.h>
#include <wincred.h>
#include <stdlib.h>
#include <string.h>

static WCHAR *const names[] = {L"triccheballacche/chat", L"triccheballacche/ChatGPT", L"triccheballacche/audio"};

char *keyring_read(Credential id) {
	CREDENTIALW *item;
	if (!CredReadW(names[id], CRED_TYPE_GENERIC, 0, &item))
		return NULL;
	size_t size = item->CredentialBlobSize;
	char *value = malloc(size + 1);
	if (value) {
		memcpy(value, item->CredentialBlob, size);
		value[size] = 0;
	}
	CredFree(item);
	return value;
}

int keyring_write(Credential id, const char *value) {
	if (!value)
		return CredDeleteW(names[id], CRED_TYPE_GENERIC, 0) || GetLastError() == ERROR_NOT_FOUND ? 0 : -1;
	size_t size = strlen(value);
	if (size > CRED_MAX_CREDENTIAL_BLOB_SIZE)
		return -1;
	CREDENTIALW item = {.Type = CRED_TYPE_GENERIC,
	    .TargetName = names[id],
	    .CredentialBlob = (BYTE *)value,
	    .CredentialBlobSize = (DWORD)size,
	    .Persist = CRED_PERSIST_LOCAL_MACHINE};
	return CredWriteW(&item, 0) ? 0 : -1;
}
