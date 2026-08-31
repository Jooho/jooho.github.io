---
title: "cert mode: signing OCI images with a self-managed PKI"
description: "Build a CA chain + SAN identity with cert-manager, sign with cosign, and verify end to end - a hands-on PoC on kind (the happy path plus the cases that must fail)."
pubDate: 2026-08-30
tags: ["oci-signing", "cosign", "cert-manager"]
series: "OCI Image Signing"
seriesOrder: 1
lang: en
translationKey: oci-signing-cert-mode
---

> A deep dive from the [OCI Image Signing and Verification](/blog/oci-image-signing-overview) series. What signing is (cosign, digests, a separate artifact) was covered in the overview, so here we run **cert mode** on kind.

The **cert** model builds trust on a PKI you operate. You sign with a private key whose certificate is issued by a CA you control, and verification passes anything that "chains to that CA **and** carries the expected identity (SAN)". Because trust lives in the **CA** rather than a single key, rotation just works, and verification is fully offline with no external service - a good fit for air-gapped clusters.

First, one misconception to clear up: cert mode is **not** symmetric. It is asymmetric (public-key) X.509 - a private key signs, the public CA verifies.

## Environment setup (cert-only additions)

Finish the common setup (KServe clone + kind + local registry + cosign + openssl + the `kserve` namespace) in the overview's [Try it yourself: environment setup](/blog/oci-image-signing-overview) first. cert mode adds **cert-manager and a self-signed Issuer** on top of that.

```bash
# Move to kserve folder
# cd kserve

# cert-manager (KServe script)
hack/setup/infra/manage.cert-manager-helm.sh

# self-signed Issuer
kubectl apply -f - <<'EOF'
apiVersion: cert-manager.io/v1
kind: Issuer
metadata: { name: selfsigned-issuer, namespace: kserve }
spec: { selfSigned: {} }
EOF
```

## How cert mode works

- **Sign**: sign the payload with the leaf private key, and attach that leaf certificate (its SAN carries the signer identity) plus the CA chain to the signature artifact.
- **Verify**: check that the attached certificate (1) chains to a trusted CA, and (2) has a **SAN** matching the expected pattern. The [transparency log (Rekor)](https://docs.sigstore.dev/logging/overview/) and [SCT](https://certificate.transparency.dev/) are turned off - those belong to the public keyless flow.

The **SAN** is the part people trip on. It is not a signing "method" but *who the signer is* (e.g. `https://kserve.io/kernelcache-signer`). Verification means "we only trust what **this identity** signed", not "any certificate our CA happened to issue".

## Building the PKI (cert-manager)

Bootstrap a CA from the self-signed Issuer, then issue a signing leaf from that CA. Here is how the resulting Secret feeds signing and verification, respectively:

![cert mode PKI](/blog/oci-signing/cert-pki-en.svg)

```bash
kubectl apply -f - <<'EOF'
# (1) CA certificate (trust root)
apiVersion: cert-manager.io/v1
kind: Certificate
metadata: { name: kernelcache-ca, namespace: kserve }
spec:
  isCA: true
  commonName: kernelcache-ca
  secretName: kernelcache-ca
  privateKey: { algorithm: ECDSA, size: 256 }
  issuerRef: { name: selfsigned-issuer, kind: Issuer }
---
# (2) CA Issuer that issues leaves from that CA
apiVersion: cert-manager.io/v1
kind: Issuer
metadata: { name: kernelcache-ca-issuer, namespace: kserve }
spec:
  ca: { secretName: kernelcache-ca }
---
# (3) Signing leaf - uris = SAN identity, PKCS8 so cosign can read the key
apiVersion: cert-manager.io/v1
kind: Certificate
metadata: { name: kernelcache-signer, namespace: kserve }
spec:
  secretName: kernelcache-signer
  commonName: kernelcache-signer
  uris: ["https://kserve.io/kernelcache-signer"]
  privateKey: { algorithm: ECDSA, size: 256, encoding: PKCS8 }
  usages: ["digital signature", "code signing"]
  issuerRef: { name: kernelcache-ca-issuer, kind: Issuer }
EOF
```

> **Order matters**: applying signer (3) alone stalls at `Ready:False (DoesNotExist)`, because the CA Issuer it references does not exist yet. CA (1) -> CA Issuer (2) must be Ready before the leaf (3) can be issued on top.

Confirm the issued leaf looks as expected.

```bash
kubectl get secret kernelcache-signer -n kserve \
  -o jsonpath='{.data.tls\.crt}' | base64 -d | \
  openssl x509 -noout -text | grep -A1 -E "Issuer:|Key Usage|Extended Key Usage|Subject Alternative Name"
```
```text
        Issuer: CN=kernelcache-ca
            X509v3 Key Usage: critical
                Digital Signature
            X509v3 Extended Key Usage:
                Code Signing
            X509v3 Subject Alternative Name:
                URI:https://kserve.io/kernelcache-signer
```

Issued by our CA (`CN=kernelcache-ca`), carrying Digital Signature + Code Signing usage, with the identity (URI SAN) `https://kserve.io/kernelcache-signer` - these three are exactly what the verifier will check.

## Preparing an image to sign

Build a tiny image that stands in for a kernel cache, push it to the local registry, and grab the **digest, not the tag**.

```bash
mkdir -p /tmp/kc-demo && cd /tmp/kc-demo
echo "fake precompiled GPU kernel $(date -u +%s)" > kernel.bin
printf 'FROM scratch\nCOPY kernel.bin /kernel.bin\n' > Dockerfile
DEMO_IMG=localhost:5001/kernelcache/demo
docker build -t "${DEMO_IMG}:v1" .
docker push "${DEMO_IMG}:v1"
DIGEST=$(docker inspect --format='{{index .RepoDigests 0}}' "${DEMO_IMG}:v1")
echo "$DIGEST"    # localhost:5001/kernelcache/demo@sha256:...
```

## Signing

Pull the signing materials out of the Secret. cosign's `--key` does not accept a raw PEM, so import the key into cosign's format once.

```bash
kubectl get secret kernelcache-signer -n kserve -o jsonpath='{.data.tls\.key}' | base64 -d > signer.key
kubectl get secret kernelcache-signer -n kserve -o jsonpath='{.data.tls\.crt}' | base64 -d > signer.crt
kubectl get secret kernelcache-signer -n kserve -o jsonpath='{.data.ca\.crt}'  | base64 -d > ca.crt

COSIGN_PASSWORD="" cosign import-key-pair --key signer.key --output-key-prefix cosign-signer
# -> produces cosign-signer.key (ENCRYPTED SIGSTORE PRIVATE KEY)
```

Now sign **against the digest**. The flags tell cosign to use our own CA, skip the tlog, and write the classic `.sig` format (each flag is explained in "gotchas" below).

```bash
COSIGN_PASSWORD="" cosign sign --key cosign-signer.key \
  --certificate signer.crt --certificate-chain ca.crt \
  --new-bundle-format=false --use-signing-config=false --tlog-upload=false \
  --allow-http-registry --yes "$DIGEST"
# -> Pushing signature to: localhost:5001/kernelcache/demo
```

## Verifying (the happy path)

Check the chain with the CA bundle (`ca.crt`) and match the SAN identity.

```bash
cosign verify --new-bundle-format=false --ca-roots ca.crt \
  --certificate-identity-regexp '^https://kserve\.io/kernelcache-signer$' \
  --certificate-oidc-issuer-regexp '.*' \
  --insecure-ignore-tlog=true --insecure-ignore-sct=true \
  --allow-http-registry "$DIGEST"
```
```text
Verification for localhost:5001/kernelcache/demo@sha256:... --
The following checks were performed on each of these signatures:
  - The cosign claims were validated
  - The code-signing certificate was verified using trusted certificate authority certificates

[{"critical":{ ... "image":{"docker-manifest-digest":"sha256:..."} ...},
  "optional":{"Subject":"https://kserve.io/kernelcache-signer"}}]
```

The payload's `docker-manifest-digest` equals our image digest, and `Subject` is our SAN identity.

> The `--insecure-ignore-tlog/sct=true` flags trigger a "Skipping tlog verification is insecure" warning. That is a generic warning aimed at keyless (public Rekor); cert mode never uses a public log, so it is expected. (If you need timestamps, attach a TSA (RFC3161) instead of Rekor.)

## The real proof: it must fail when it should

A single pass proves nothing. What proves trust is **whether it fails when it should**.

Verification passes three gates in order - **is there a signature -> does it chain to the CA -> does the SAN identity match**. Each case below fails at a **different gate**.

![Verification gates and where each fails](/blog/oci-signing/verify-checks-en.svg)

```bash
# Bundle the common verify flags into a variable. Commands below assume bash ($V):
#   bash:  V="--new-bundle-format=false --insecure-ignore-tlog=true --insecure-ignore-sct=true --allow-http-registry"   ->  cosign verify $V ...
#   zsh :  V=(--new-bundle-format=false --insecure-ignore-tlog=true --insecure-ignore-sct=true --allow-http-registry)  ->  cosign verify "${V[@]}" ...
#          (zsh does not word-split an unquoted string, so use an array + "${V[@]}")
V="--new-bundle-format=false --insecure-ignore-tlog=true --insecure-ignore-sct=true --allow-http-registry"

# (A) wrong identity -> fails (this identity only, not just any cert from that CA)
cosign verify $V --ca-roots ca.crt \
  --certificate-identity-regexp '^https://kserve\.io/someone-else$' \
  --certificate-oidc-issuer-regexp '.*' "$DIGEST"
# Error: no matching signatures: none of the expected identities matched what was in the
#   certificate, got subjects [https://kserve.io/kernelcache-signer]

# (B) different CA -> fails (only what our CA issued)
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes \
  -keyout other.key -out other-ca.crt -days 1 -subj "/CN=other-ca"
cosign verify $V --ca-roots other-ca.crt \
  --certificate-identity-regexp '.*' --certificate-oidc-issuer-regexp '.*' "$DIGEST"
# Error: no matching signatures: cert verification failed:
#   x509: certificate signed by unknown authority

# (C) an unsigned, different digest -> fails (no signature, bound to content)
echo "different $(date +%s)" > kernel.bin
docker build -t "${DEMO_IMG}:unsigned" . && docker push "${DEMO_IMG}:unsigned"
UNSIGNED=$(docker inspect --format='{{index .RepoDigests 0}}' "${DEMO_IMG}:unsigned")
cosign verify $V --ca-roots ca.crt \
  --certificate-identity-regexp '.*' --certificate-oidc-issuer-regexp '.*' "$UNSIGNED"
# Error: no signatures found
```

One happy pass + (A)(B)(C) all failing = proof that **only "issued by our CA, signed by this identity, for this exact digest" passes**. The failure reasons differ too: identity mismatch / CA chain failure / no signature.

## cosign v3 gotchas (CLI only)

cosign v3 wires in the new sigstore machinery by default (TUF signing-config, new bundle). Going tlog-free with your own CA needs a few opt-outs.

- **`--key` takes only cosign's format** -> convert with `import-key-pair` (a raw PEM gives `unsupported pem type`).
- **cert-manager ECDSA keys default to SEC1** -> `encoding: PKCS8` is required (otherwise `unsupported pem type: EC PRIVATE KEY`).
- **the new bundle is the default** -> `--new-bundle-format=false` on both sign and verify (our verifier uses the classic `.sig`). Otherwise verify demands `--trusted-root` instead of `--ca-roots`.
- **a TUF signing-config is the default** -> `--use-signing-config=false` is needed for `--tlog-upload=false` to take effect.
- local http registry needs `--allow-http-registry`.

## The controller implementation has none of this

Every gotcha above comes from the **cosign CLI wrapper**. A real controller signing with the sigstore **Go SDK** has none of this friction - it parses PEM directly (we handle SEC1/PKCS8 ourselves), never calls Rekor, and writes the classic `.sig` straight through `static.NewSignature`. That is why the CLI was fussier, and it maps exactly onto the verifier (`cosign.VerifyImageSignatures` + `CheckOpts{RootCerts, IgnoreTlog, IgnoreSCT, Identities}`).

## Appendix: the full script

With the PKI in place, sign -> verify in one go:

```bash
cd /tmp/kc-demo
# materials
kubectl get secret kernelcache-signer -n kserve -o jsonpath='{.data.tls\.key}' | base64 -d > signer.key
kubectl get secret kernelcache-signer -n kserve -o jsonpath='{.data.tls\.crt}' | base64 -d > signer.crt
kubectl get secret kernelcache-signer -n kserve -o jsonpath='{.data.ca\.crt}'  | base64 -d > ca.crt
COSIGN_PASSWORD="" cosign import-key-pair --key signer.key --output-key-prefix cosign-signer

# image
DEMO_IMG=localhost:5001/kernelcache/demo
docker build -t "${DEMO_IMG}:v1" . && docker push "${DEMO_IMG}:v1"
DIGEST=$(docker inspect --format='{{index .RepoDigests 0}}' "${DEMO_IMG}:v1")

# sign
COSIGN_PASSWORD="" cosign sign --key cosign-signer.key \
  --certificate signer.crt --certificate-chain ca.crt \
  --new-bundle-format=false --use-signing-config=false --tlog-upload=false \
  --allow-http-registry --yes "$DIGEST"

# verify
cosign verify --new-bundle-format=false --ca-roots ca.crt \
  --certificate-identity-regexp '^https://kserve\.io/kernelcache-signer$' \
  --certificate-oidc-issuer-regexp '.*' \
  --insecure-ignore-tlog=true --insecure-ignore-sct=true \
  --allow-http-registry "$DIGEST"
```
