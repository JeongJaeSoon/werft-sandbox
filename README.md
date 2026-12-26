# mail-worker

Reads messages from a queue and sends them over HTTP to the mail relay.

```sh
make test
make run
```

## Local https with a self-signed certificate

Generate a certificate (needs `openssl`; written to `certs/`, which is git-ignored):

```sh
make certs
```

Start the local https relay in one terminal, then run the worker against it in another:

```sh
make dev-relay                       # https://localhost:8443/send

RELAY_URL=https://localhost:8443/send \
RELAY_CA_FILE=certs/localhost.crt \
make run
```

`RELAY_CA_FILE` adds the certificate to the trusted roots for the worker only; certificate
verification stays on. Without it the worker rejects the certificate
(`x509: certificate signed by unknown authority`). Do not disable verification instead.
The certificate is valid for 365 days for `localhost`, `127.0.0.1` and `::1`.
`RELAY_URL` defaults to `http://localhost:8025/send` when unset.
