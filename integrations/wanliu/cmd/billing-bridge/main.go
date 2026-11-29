// Run alongside an existing native relay when its binary and UI are managed separately.
package main

import (
	"log"
	"net"
	"net/http"
	"os"
	"strconv"
	"time"

	unihub "github.com/QuantumNous/new-api/service/wanliubilling"
	"github.com/gin-gonic/gin"
)

func main() {
	cfg := unihub.ConfigFromEnv()
	native := cfg.UpstreamBaseURL != "" && cfg.UpstreamAPIKey != ""
	ocr := cfg.OCRUpstreamBaseURL != "" && cfg.OCRUpstreamAPIKey != ""
	if !cfg.Enabled || cfg.UpstreamSimulator || cfg.InternalURL == "" || cfg.ServiceToken == "" || (!native && !ocr) {
		log.Fatal("missing production billing configuration")
	}
	gin.SetMode(gin.ReleaseMode)
	router := gin.New()
	router.Use(gin.Recovery())
	unihub.Register(router, unihub.NewClient(cfg))
	port := os.Getenv("UNIHUB_BRIDGE_PORT")
	if port == "" {
		port = "14151"
	}
	n, err := strconv.Atoi(port)
	if err != nil || n < 1 || n > 65535 {
		log.Fatal("invalid bridge port")
	}
	server := &http.Server{Addr: net.JoinHostPort("127.0.0.1", port), Handler: router, ReadHeaderTimeout: 10 * time.Second, ReadTimeout: 60 * time.Second, IdleTimeout: 60 * time.Second}
	log.Fatal(server.ListenAndServe())
}
