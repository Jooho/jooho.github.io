---
title: "cert 모드: 자체 PKI로 OCI 이미지 서명하기"
description: "cert-manager로 CA 체인 + SAN 신원을 만들고, cosign으로 서명한 뒤 검증까지 - kind에서 직접 따라 하는 PoC (정상 통과 + 실패해야 정상인 케이스)."
pubDate: 2026-08-30
tags: ["oci-signing", "cosign", "cert-manager"]
series: "OCI Image Signing"
seriesOrder: 1
lang: ko
translationKey: oci-signing-cert-mode
---

> [OCI 이미지 서명과 검증](/blog/oci-image-signing-overview/ko) 시리즈의 딥다이브입니다. 서명이 무엇인지(cosign, digest, 별도 아티팩트)는 개요 글에서 다뤘으니, 여기서는 **cert 모드**를 kind에서 직접 돌려봅니다.

**cert** 모드는 내가 운영하는 PKI로 신뢰를 세웁니다. 내가 통제하는 CA가 발급한 인증서를 가진 개인키로 서명하고, 검증은 "그 CA로 체인이 이어지고 + 기대한 신원(SAN)을 가진" 서명이면 통과시킵니다. 신뢰가 특정 키가 아니라 **CA**에 있어서 키 로테이션이 그냥 되고, 외부 서비스 없이 오프라인으로 검증되어 air-gap 환경에도 맞습니다.

먼저 오해 하나 바로잡기: cert 모드는 **대칭키가 아닙니다.** 비대칭(공개키) X.509입니다 - 개인키로 서명하고, 공개된 CA로 검증합니다.

## 환경 준비 (cert 전용 추가분)

공통 환경(KServe clone + kind + 로컬 registry + cosign + openssl + `kserve` 네임스페이스)은 개요 글의 [직접 해보기: 환경 준비](/blog/oci-image-signing-overview/ko)를 먼저 끝내세요. cert 모드는 여기에 **cert-manager와 self-signed Issuer**가 추가로 필요합니다.

```bash
# Move to kserve folder
# cd kserve

# cert-manager (KServe 스크립트)
hack/setup/infra/manage.cert-manager-helm.sh

# self-signed Issuer
kubectl apply -f - <<'EOF'
apiVersion: cert-manager.io/v1
kind: Issuer
metadata: { name: selfsigned-issuer, namespace: kserve }
spec: { selfSigned: {} }
EOF
```

## cert 모드가 어떻게 동작하나

- **서명**: leaf 개인키로 payload를 서명하고, 그 leaf 인증서(SAN에 서명자 신원이 들어있음)와 CA 체인을 서명 아티팩트에 첨부한다.
- **검증**: 첨부된 인증서가 (1) 신뢰하는 CA로 체인이 이어지는지, (2) 인증서의 **SAN**이 기대 패턴과 맞는지 확인한다. [투명성 로그(Rekor)](https://docs.sigstore.dev/logging/overview/)와 [SCT](https://certificate.transparency.dev/)는 끈다 - 그건 public keyless 흐름의 것이다.

여기서 **SAN**이 헷갈리기 쉽습니다. SAN은 서명 "방법"이 아니라 *서명자가 누구인가*를 나타내는 인증서 필드입니다(예: `https://kserve.io/kernelcache-signer`). 검증은 "우리 CA가 발급한 아무 인증서"가 아니라 "**이 신원**이 서명한 것"만 믿겠다는 뜻입니다.

## PKI 만들기 (cert-manager)

self-signed Issuer로 CA를 부트스트랩하고, 그 CA로 서명용 leaf를 발급합니다. 결과 Secret을 서명/검증이 각각 어떻게 쓰는지까지 그림으로 보면:

![cert 모드 PKI](/blog/oci-signing/cert-pki-ko.svg)

```bash
kubectl apply -f - <<'EOF'
# (1) CA 인증서 (신뢰 뿌리)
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
# (2) 그 CA로 leaf를 발급하는 CA Issuer
apiVersion: cert-manager.io/v1
kind: Issuer
metadata: { name: kernelcache-ca-issuer, namespace: kserve }
spec:
  ca: { secretName: kernelcache-ca }
---
# (3) 서명용 leaf - uris = SAN 신원, cosign이 키를 읽도록 PKCS8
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

> **순서 주의**: signer(3)만 먼저 apply하면 `Ready:False (DoesNotExist)`로 멈춥니다. signer가 참조하는 CA Issuer가 아직 없어서입니다. CA(1) -> CA Issuer(2)가 Ready가 돼야 그 위에서 leaf(3)가 발급됩니다.

발급된 leaf가 기대대로인지 확인합니다.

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

우리 CA(`CN=kernelcache-ca`)가 발급했고, Digital Signature + Code Signing usage를 갖고, 신원(URI SAN)이 `https://kserve.io/kernelcache-signer` - 이 세 개가 곧 검증기가 확인할 항목입니다.

## 서명할 이미지 준비

커널 캐시 이미지를 흉내 낸 작은 이미지를 만들어 로컬 registry에 올리고, **태그가 아니라 digest**를 뽑습니다.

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

## 서명

서명 재료를 Secret에서 꺼냅니다. cosign의 `--key`는 raw PEM을 안 받으므로, 키를 cosign 포맷으로 한 번 import합니다.

```bash
kubectl get secret kernelcache-signer -n kserve -o jsonpath='{.data.tls\.key}' | base64 -d > signer.key
kubectl get secret kernelcache-signer -n kserve -o jsonpath='{.data.tls\.crt}' | base64 -d > signer.crt
kubectl get secret kernelcache-signer -n kserve -o jsonpath='{.data.ca\.crt}'  | base64 -d > ca.crt

COSIGN_PASSWORD="" cosign import-key-pair --key signer.key --output-key-prefix cosign-signer
# -> cosign-signer.key (ENCRYPTED SIGSTORE PRIVATE KEY) 생성
```

이제 **digest를 대상으로** 서명합니다. 자체 CA로 tlog 없이 옛 `.sig` 포맷으로 서명하도록 플래그를 줍니다(각 플래그는 아래 "함정" 참고).

```bash
COSIGN_PASSWORD="" cosign sign --key cosign-signer.key \
  --certificate signer.crt --certificate-chain ca.crt \
  --new-bundle-format=false --use-signing-config=false --tlog-upload=false \
  --allow-http-registry --yes "$DIGEST"
# -> Pushing signature to: localhost:5001/kernelcache/demo
```

## 검증 (정상)

CA 번들(`ca.crt`)로 체인을 확인하고, SAN 신원을 매칭합니다.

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

payload의 `docker-manifest-digest`가 우리 이미지 digest와 같고, `Subject`가 우리 SAN 신원입니다.

> `--insecure-ignore-tlog/sct=true`가 붙어 "Skipping tlog verification is insecure" 경고가 뜨는데, 이는 keyless(공개 Rekor)를 가정한 일반 경고입니다. cert 모드는 애초에 공개 로그를 안 쓰므로 예상된 것입니다. (타임스탬프가 필요하면 Rekor 대신 TSA(RFC3161)를 붙일 수 있습니다.)

## 진짜 증명: 틀리면 실패해야 한다

한 번 통과한 것만으로는 아무것도 증명되지 않습니다. **실패해야 할 때 실패하는지**가 신뢰의 증명입니다.

검증은 세 관문을 차례로 지납니다 - **서명이 있나 → CA로 체인이 이어지나 → SAN 신원이 맞나**. 아래 세 케이스는 각각 **다른 관문에서** 걸립니다.

![검증 관문과 각 실패 지점](/blog/oci-signing/verify-checks-ko.svg)

```bash
# 검증 공통 플래그를 변수로 묶는다. 아래 명령은 bash($V) 기준:
#   bash:  V="--new-bundle-format=false --insecure-ignore-tlog=true --insecure-ignore-sct=true --allow-http-registry"   →  cosign verify $V ...
#   zsh :  V=(--new-bundle-format=false --insecure-ignore-tlog=true --insecure-ignore-sct=true --allow-http-registry)  →  cosign verify "${V[@]}" ...
#          (zsh는 따옴표 없는 문자열을 단어분리하지 않으므로 배열 + "${V[@]}")
V="--new-bundle-format=false --insecure-ignore-tlog=true --insecure-ignore-sct=true --allow-http-registry"

# (A) 잘못된 identity -> 실패 (그 CA의 아무 cert가 아니라 이 신원만)
cosign verify $V --ca-roots ca.crt \
  --certificate-identity-regexp '^https://kserve\.io/someone-else$' \
  --certificate-oidc-issuer-regexp '.*' "$DIGEST"
# Error: no matching signatures: none of the expected identities matched what was in the
#   certificate, got subjects [https://kserve.io/kernelcache-signer]

# (B) 다른 CA -> 실패 (우리 CA가 발급한 것만)
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes \
  -keyout other.key -out other-ca.crt -days 1 -subj "/CN=other-ca"
cosign verify $V --ca-roots other-ca.crt \
  --certificate-identity-regexp '.*' --certificate-oidc-issuer-regexp '.*' "$DIGEST"
# Error: no matching signatures: cert verification failed:
#   x509: certificate signed by unknown authority

# (C) 서명 없는 다른 digest -> 실패 (서명 없음, 내용에 묶임)
echo "different $(date +%s)" > kernel.bin
docker build -t "${DEMO_IMG}:unsigned" . && docker push "${DEMO_IMG}:unsigned"
UNSIGNED=$(docker inspect --format='{{index .RepoDigests 0}}' "${DEMO_IMG}:unsigned")
cosign verify $V --ca-roots ca.crt \
  --certificate-identity-regexp '.*' --certificate-oidc-issuer-regexp '.*' "$UNSIGNED"
# Error: no signatures found
```

정상 1건 통과 + (A)(B)(C) 전부 실패 = **"우리 CA가 발급한, 이 신원이 서명한, 바로 이 digest"만 통과**한다는 증명입니다. 실패 사유도 각각 다르게 드러납니다: identity 불일치 / CA 체인 실패 / 서명 없음.

## cosign v3 함정 모음 (CLI 한정)

cosign v3는 기본으로 신규 sigstore 기계장치(TUF signing-config, 신규 bundle)를 끼웁니다. 자체 CA로 tlog 없이 가려면 몇 가지 opt-out이 필요합니다.

- **`--key`는 cosign 포맷만** 받는다 -> `import-key-pair`로 변환 (raw PEM 주면 `unsupported pem type` 에러).
- **cert-manager ECDSA 키 기본은 SEC1** -> `encoding: PKCS8` 필요 (안 그러면 `unsupported pem type: EC PRIVATE KEY`).
- **신규 bundle이 기본** -> 서명/검증 양쪽에 `--new-bundle-format=false` (우리 검증기는 옛 `.sig`를 쓰므로). 안 그러면 verify에서 `--ca-roots` 대신 `--trusted-root`를 요구.
- **TUF signing-config가 기본** -> `--use-signing-config=false` 를 줘야 `--tlog-upload=false`가 유효.
- 로컬 http registry엔 `--allow-http-registry`.

## 컨트롤러 구현은 이 함정이 없다

위 함정들은 전부 **cosign CLI 포장** 때문입니다. 실제 컨트롤러가 sigstore **Go SDK**로 서명하면 이 마찰이 없습니다 - PEM을 직접 파싱하고(SEC1/PKCS8 우리가 처리), Rekor를 아예 호출하지 않으며, `static.NewSignature`로 옛 `.sig`를 바로 씁니다. CLI가 더 번거로웠던 이유가 이것이고, 검증기(`cosign.VerifyImageSignatures` + `CheckOpts{RootCerts, IgnoreTlog, IgnoreSCT, Identities}`)와도 정확히 대응됩니다.

## 부록: 전체 스크립트

PKI가 준비된 상태에서 서명 -> 검증까지 한 번에:

```bash
cd /tmp/kc-demo
# 재료
kubectl get secret kernelcache-signer -n kserve -o jsonpath='{.data.tls\.key}' | base64 -d > signer.key
kubectl get secret kernelcache-signer -n kserve -o jsonpath='{.data.tls\.crt}' | base64 -d > signer.crt
kubectl get secret kernelcache-signer -n kserve -o jsonpath='{.data.ca\.crt}'  | base64 -d > ca.crt
COSIGN_PASSWORD="" cosign import-key-pair --key signer.key --output-key-prefix cosign-signer

# 이미지
DEMO_IMG=localhost:5001/kernelcache/demo
docker build -t "${DEMO_IMG}:v1" . && docker push "${DEMO_IMG}:v1"
DIGEST=$(docker inspect --format='{{index .RepoDigests 0}}' "${DEMO_IMG}:v1")

# 서명
COSIGN_PASSWORD="" cosign sign --key cosign-signer.key \
  --certificate signer.crt --certificate-chain ca.crt \
  --new-bundle-format=false --use-signing-config=false --tlog-upload=false \
  --allow-http-registry --yes "$DIGEST"

# 검증
cosign verify --new-bundle-format=false --ca-roots ca.crt \
  --certificate-identity-regexp '^https://kserve\.io/kernelcache-signer$' \
  --certificate-oidc-issuer-regexp '.*' \
  --insecure-ignore-tlog=true --insecure-ignore-sct=true \
  --allow-http-registry "$DIGEST"
```
