---
sourceHash: 916b0a6a1d50d1f1
---

# Documentación {#documentation}

Las guías siguen las pantallas de Pitrus, paso a paso, en el orden del recorrido: desde la primera instalación hasta la
recuperación de Pitrus tras la pérdida de su servidor.

1. [Instalar Pitrus](/guides/install) en Dokploy, con su primera cuenta, su clave maestra, su acceso a Dokploy, su
   almacenamiento y su canal de alertas.
2. [Proteger una base de datos](/guides/protect): el agente de su servidor y, después, las copias continuas.
3. [Restaurar una base de datos a un minuto](/guides/restore), junto a la original.
4. [Conmutar](/guides/switch-over) a una base de datos restaurada: traspasarla o redirigir las aplicaciones.
5. [Responder a una alerta](/guides/alerts): lo que significa cada alerta, qué comprobar, y la señal de vida que avisa
   cuando todo un servidor está caído.
6. [Recuperar Pitrus](/guides/recover-the-tool) a partir de sus copias de seguridad, tras perder su servidor.

Y como referencia:

- [Modelo de seguridad](/guides/security-model): las claves, quién las tiene y contra qué no protege Pitrus.
- [Versiones de Dokploy compatibles](/guides/dokploy-versions).

La [arquitectura](repo:docs/architecture.md) describe cómo está construido Pitrus, y los
[registros de decisiones de arquitectura](repo:docs/adr) dan los motivos de cada decisión.

<!-- TODO(V7): serve the architecture and the ADRs on the site once they are published; until then, they are read on GitHub. -->
