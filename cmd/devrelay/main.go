// Command devrelay is a local stand-in for the mail relay that serves https
// with a given certificate. For development only.
package main

import (
	"flag"
	"io"
	"log"
	"net/http"
)

func main() {
	addr := flag.String("addr", "localhost:8443", "listen address")
	cert := flag.String("cert", "certs/localhost.crt", "certificate file")
	key := flag.String("key", "certs/localhost.key", "private key file")
	flag.Parse()
	http.HandleFunc("/send", func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		log.Printf("received: %s", body)
		w.WriteHeader(http.StatusAccepted)
	})
	log.Printf("devrelay listening on https://%s", *addr)
	log.Fatal(http.ListenAndServeTLS(*addr, *cert, *key, nil))
}
